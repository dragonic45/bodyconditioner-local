// Synthetic app-contract side of the UI tests. No system storage or network.
export function staffFieldLab() {
  const actor = { id:'qa-s1', displayName:'가상 직원', role:'therapist', realmId:'qa-field', storeId:'store', deviceId:'lab' };
  const state = { actor, resident:null, owner:null, online:false, actions:[], calls:0, previews:0,
    deny:false, expires:Date.now()+7200000, written:0, failWrite:false, resetScope:false, hold:null, local:false,
    customers:[{id:'a',name:'가상 담당 고객',visitId:'v1',visitIds:['v1'],charts:[]}] };
  const fail = code => { throw { code }; };
  const inspect = sessionId => ({ok:true,actor:{...actor, ...(state.resetScope ? {id:'another'} : {})},
    sessionId,online:state.online,expiresAt:new Date(state.expires).toISOString()});
  state.invoke = async (command, {input}) => {
    const { action, sessionId, request } = input;
    if (command !== 'hub_staff_field' || !sessionId) throw Error('Unexpected test request');
    state.actions.push(action);
    if (action === 'close') { if (state.owner === sessionId) state.owner = null; return {ok:true}; }
    if (action === 'open') {
      if (state.hold) await state.hold;
      if (input.local && !state.local) fail('FIELD_NOT_PREPARED');
      if (![actor.id,actor.displayName].includes(input.staffId) || input.pin !== '203040') fail('FIELD_LOGIN_FAILED');
      state.owner = sessionId; state.online = !input.local;
      return inspect(sessionId);
    }
    if (state.owner !== sessionId) return fail('FIELD_ACCESS_DENIED');
    if (action === 'inspect') return inspect(sessionId);
    if (action === 'vault') {
      if (request.expected.staffId !== actor.id) return fail('FIELD_ACCESS_DENIED');
      const saved = state.resident ?? {ok:true,version:0,content:null};
      if (request.action === 'read') return {...saved};
      if (state.failWrite || request.action !== 'write' || saved.version !== request.version) return fail('ASSIGNED_VAULT_UNAVAILABLE');
      state.resident = {ok:true,version:saved.version+1,content:request.content};
      state.written++; state.local=true;
      return {...state.resident,content:null};
    }
    if (action === 'exchange') {
      state.calls++;
      if (!state.online) fail('FIELD_ACCESS_DENIED');
      if (state.deny) fail('ASSIGNED_CHART_DENIED');
      const {customerId,sequence,sessionId:stream,scope} = request;
      const data = {ok:true,version:1,customerId,sessionId:stream,sequence,syntheticDataOnly:true,realCustomerDataAllowed:false,
        realmId:actor.realmId,storeId:actor.storeId,staffId:actor.id};
      if (scope === 'assigned-charts-v1') return {...data, customers:structuredClone(state.customers),
        issuedAt:new Date().toISOString(),expiresAt:new Date(state.expires).toISOString()};
      if (scope === 'assigned-preview-v1') { state.previews++; return {...data,previews:[]}; }
    }
    return fail('FIELD_ACCESS_DENIED');
  };
  return state;
}
