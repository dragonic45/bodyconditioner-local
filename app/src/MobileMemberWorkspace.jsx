import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowsClockwise, GlobeHemisphereWest, Storefront, WarningCircle } from '@phosphor-icons/react';
import { createMemberSession, memberNotice } from './mobileMemberSession.js';
import PersonalChartPanel from './PersonalChartPanel.jsx';
import StaffFieldWorkspace from './StaffFieldWorkspace.jsx';
import './mobileMember.css';

const IDLE = 10 * 60 * 1000;
const START = { state:'starting' };
export default function MobileMemberWorkspace({ paired, onExit, invoke }) {
  const [attempt, retry] = useState(0);
  const [page, render] = useState(START);
  const exit = useRef(onExit), inspect = useRef(null), handle = useRef(null);
  exit.current = onExit;
  function back() { handle.current?.close(); exit.current(); }
  useEffect(() => {
    let ended = false, opened = false, querying = false, admitted = false, timer;
    let failures = 0, lastInput = Date.now();
    const start = Date.now();
    const current = () => !ended && handle.current === client;
    const client = createMemberSession({invoke, onLock:code => { if (current()) fail(code); }});
    handle.current = client;
    function fail(reason) {
      if (!current()) return;
      ended = true;
      clearTimeout(timer);
      client.close();
      render({state:'error',text:memberNotice(reason)});
    }
    function leave() {
      if (!current() || !admitted) return;
      ended = true;
      clearTimeout(timer);
      client.close();
      exit.current();
    }
    async function check() {
      if (!current() || querying || !opened || document.hidden) return;
      querying = true;
      clearTimeout(timer);
      try {
        if (admitted) {
          await client.inspect();
          return;
        }
        const next = await client.status();
        if (!current()) return;
        failures = 0;
        if (['personal','store'].includes(next.state)) {
          admitted = true;
          if (document.hidden) { leave(); return; }
          if (next.paired !== paired) { fail('MEMBER_PROOF_INVALID'); return; }
          lastInput = Date.now();
          render(next);
        } else if (!['pending','exchanging'].includes(next.state)) fail('MEMBER_AUTH_REQUIRED');
        else render(next);
      } catch (error) {
        if (!current() || document.hidden) return;
        if (!admitted && ['MEMBER_TIMEOUT','MEMBER_NOT_AVAILABLE'].includes(error.code) && ++failures < 3) {
          render({state:'pending',text:'본사 응답을 기다리고 있습니다. 연결을 확인해 주세요.'});
        } else fail(error);
      } finally {
        querying = false;
        if (current() && !document.hidden) timer = setTimeout(check, admitted ? 15000 : failures ? 5000 : 2500);
      }
    }
    inspect.current = check;
    const startTimer = setTimeout(async () => {
      if (!current()) return;
      try {
        await client.begin();
        if (!current()) return;
        opened = true;
        render({state:'pending'});
        timer = setTimeout(check,1300);
      } catch (error) { fail(error); }
    },0);
    const touch = () => { lastInput = Date.now(); };
    const changed = () => { if (document.hidden) leave(); else void check(); };
    const idle = setInterval(() => {
      if (!current()) return;
      if (admitted && Date.now() - lastInput >= IDLE) leave();
      else if (!admitted && Date.now() - start >= 300000) fail('MEMBER_AUTH_REQUIRED');
    },5000);
    document.addEventListener('visibilitychange',changed);
    window.addEventListener('pagehide',leave);
    window.addEventListener('bodyconditioner:staff-field-closed',leave);
    for (const event of ['pointerdown','keydown','input','scroll']) document.addEventListener(event,touch,true);
    return () => {
      ended = true;
      clearTimeout(timer); clearTimeout(startTimer); clearInterval(idle);
      client.close();
      if (client === handle.current) { handle.current = null; inspect.current = null; }
      document.removeEventListener('visibilitychange',changed);
      window.removeEventListener('pagehide',leave);
      window.removeEventListener('bodyconditioner:staff-field-closed',leave);
      for (const event of ['pointerdown','keydown','input','scroll']) document.removeEventListener(event,touch,true);
    };
  },[attempt, paired, invoke]);

  if (page.state === 'personal') return <PersonalChartPanel api={page.api} onExit={back} exitLabel="로그아웃" />;
  if (page.state === 'store' && paired) return <StaffFieldWorkspace member={page} invoke={invoke}
    prepare={!page.remote} onExit={back} />;

  const store = page.state === 'store', error = page.state === 'error';
  const Icon = store ? Storefront : error ? WarningCircle : GlobeHemisphereWest;
  return <main className="sf-shell" aria-label="회원 로그인">
    <section className="sf-card mm-login">
      <button type="button" className="sf-back" onClick={back}>
        <ArrowLeft size={18} aria-hidden="true"/>{store || error ? '처음으로' : '로그인 취소'}
      </button>
      <div className="sf-heading"><span><Icon size={29} weight="duotone" aria-hidden="true"/></span>
        <div><p>BODY CONDITIONER</p><h1>{store ? '매장 회원입니다' : error ? '로그인을 마치지 못했어요' : '회원 로그인'}</h1></div>
      </div>
      {store ? <>
        <p className="sf-help">처음 한 번 매장 Wi-Fi에서 이 기기를 연결해 주세요. 직원 ID와 PIN으로 담당 차트를 준비하면 외부에서도 열 수 있습니다.</p>
        <p className="mm-hint">기존 개인 차트는 기기에 남아 있습니다. 같은 회원으로 연결한 뒤 보낼 차트를 직접 선택하세요.</p>
        <button type="button" className="sf-submit" onClick={back}>매장 PC 연결 화면으로 <ArrowRight size={18}/></button>
      </> : error ? <>
        <p role="alert" className="sf-error">{page.text}</p>
        <button className="sf-submit" type="button" onClick={() => { render(START); retry(v => v + 1); }}>로그인 다시 시작</button>
      </> : <>
        <p role="status" className="sf-help">{page.text ?? (page.state === 'starting' ? '공식 로그인 페이지를 여는 중입니다.'
          : page.state === 'exchanging' ? '계정 소속을 확인하고 있습니다.'
          : '브라우저에서 바디컨디셔너 계정으로 인증하고 앱으로 돌아오세요. 소속에 맞는 차트를 엽니다.')}</p>
        <button className="sf-submit" disabled={page.state === 'starting'} type="button" onClick={() => inspect.current?.()}>
          <ArrowsClockwise size={18} aria-hidden="true"/>로그인 결과 다시 확인
        </button>
      </>}
    </section>
  </main>;
}
