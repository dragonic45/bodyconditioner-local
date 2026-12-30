import { DatabaseSync } from 'node:sqlite';

// USD millionths. The current Korean billing month is looked up inside each
// transaction. A lost response keeps its reservation, never a free retry.
export const koreanMonth = time => new Date(time + 9 * 3600000).toISOString().slice(0, 7);
const demoLimit = 2_000_000;
const exceeded = () => { throw new Error('budget'); };

export function createPcApiBudget(path, now = Date.now) {
  let db;
  function database() {
    if (db) return db;
    const connection = new DatabaseSync(path);
    try {
      connection.exec(`PRAGMA busy_timeout=300;
        CREATE TABLE IF NOT EXISTS limits(id INTEGER PRIMARY KEY CHECK(id=1), ceiling INTEGER NOT NULL, rev INTEGER NOT NULL);
        INSERT OR IGNORE INTO limits VALUES(1,0,0);
        CREATE TABLE IF NOT EXISTS usage(month TEXT PRIMARY KEY, used INTEGER NOT NULL, demo INTEGER NOT NULL);`);
    } catch (error) { connection.close(); throw error; }
    db = connection;
    return db;
  }
  function transaction(work) {
    const conn = database();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const result = work(conn);
      conn.exec('COMMIT');
      return result;
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }
  function status(conn) {
    const month = koreanMonth(now());
    const {ceiling, rev} = conn.prepare('SELECT ceiling,rev FROM limits WHERE id=1').get();
    const {used = 0} = conn.prepare('SELECT used FROM usage WHERE month=?').get(month) ?? {};
    const {demo} = conn.prepare('SELECT COALESCE(SUM(demo),0) AS demo FROM usage').get();
    return {month, ceiling, rev, used, demo, demoLimit};
  }
  function setLimit(cents, revision) {
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > 10000000 || !Number.isSafeInteger(revision)) exceeded();
    return transaction(conn => {
      if (conn.prepare('UPDATE limits SET ceiling=?, rev=rev+1 WHERE id=1 AND rev=?').run(cents*10000,revision).changes!==1) exceeded();
      return status(conn);
    });
  }
  function reserve(amount, demo) {
    if (!Number.isSafeInteger(amount) || amount <= 0) exceeded();
    const month = transaction(conn => {
      const state = status(conn);
      if (state.used + amount > state.ceiling || (demo && state.demo + amount > demoLimit)) exceeded();
      conn.prepare(`INSERT INTO usage VALUES(?,?,?) ON CONFLICT(month)
        DO UPDATE SET used=used+excluded.used, demo=demo+excluded.demo`).run(state.month,amount,demo ? amount : 0);
      return state.month;
    });
    let settled = false;
    return actual => {
      if (settled || !Number.isSafeInteger(actual) || actual < 0) exceeded();
      transaction(conn => {
        const difference = actual - amount;
        conn.prepare('UPDATE usage SET used=used+?, demo=demo+? WHERE month=?').run(difference,demo ? difference : 0,month);
      });
      settled = true;
    };
  }
  return {status:()=>status(database()), reserve, setLimit, close(){ db?.close(); db = null; }};
}
