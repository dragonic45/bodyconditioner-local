import React from 'react';
import { createRoot } from 'react-dom/client';
import { LiveCaptionPanel } from '../../src/charting/LiveCaptionPanel.jsx';

const root = createRoot(document.getElementById('root'));
const dockHost = document.getElementById('dock');
const params = new URLSearchParams(location.search);
const line = { id: 1, startMs: 1500, speaker: 'other', text: '첫 표시', final: true, included: true };
const recovery = params.has('recover') ? { recordingId: 'review', lines: [line] } : null;
const state = window.panelCheck = {
  options: { recordingEnabled: !params.has('off'), transcriptionEnabled: !params.has('audio') },
  calls: [], reviews: [], drafts: [], source: null, mics: 0, microphoneClosed: 0, phase: '', number: 0,
  hold: params.get('hold'), unsupported: params.has('unsupported'),
  configure(options) { Object.assign(state.options, options); render(); },
};

function status(since = 0) {
  const stopped = state.phase === 'stopped';
  return {
    id: state.id, phase: state.phase, tablet: state.tablet, sequence: 1, deviceStopped: stopped || state.phase === 'paused',
    audioState: stopped ? 'saved' : 'empty', transcriptionEnabled: state.transcribe,
    rows: state.transcribe && !since ? [line] : [], lastRowId: state.transcribe ? 1 : 0,
  };
}
const client = {
  async desk(request) {
    state.calls.push(request);
    if (state.hold === request.action) {
      state.hold = null;
      await new Promise(resolve => { state.release = resolve; });
    }
    switch (request.action) {
      case 'ready':
        if (state.unsupported) return { available: true };
        return { available: true, transcriptionEnabled: request.transcriptionEnabled !== false };
      case 'devices':
        return { devices: [{ id: 'pc', kind: 'pc', label: '이 PC' }, { id: 'tab', kind: 'tablet', label: '기기 확인' }] };
      case 'tablet-status': return { state: 'ready' };
      case 'open': case 'open-tablet':
        state.id = 'session-' + ++state.number;
        state.tablet = request.action === 'open-tablet';
        state.transcribe = request.transcriptionEnabled !== false;
        state.phase = state.tablet ? 'recording' : 'offered';
        return status();
      case 'pause': state.phase = 'paused'; return status();
      case 'resume': state.phase = 'recording'; return status();
      case 'end': state.phase = 'stopped'; return status();
      case 'read': return status(request.since);
      default: throw new Error('Unexpected action');
    }
  },
  async capture(request) {
    state.calls.push(request);
    state.phase = request.action === 'release' ? 'stopped' : 'recording';
    return status();
  },
};
const workspaceDock = { visible: true, open() {}, close() {} };
const openMicrophone = async () => {
  state.mics++;
  return async () => { state.microphoneClosed++; await client.capture({ action: 'release', id: state.id }); };
};
const onManagementChange = source => { state.source = source; };
const onReviewChange = (...args) => state.reviews.push(args);
const onUse = (...args) => { state.drafts.push(args); return true; };
function render() {
  root.render(<LiveCaptionPanel storeId="store" customerId="customer" visitId="visit" receiptId="receipt"
    client={client} dockHost={dockHost} workspaceDock={workspaceDock} recovery={recovery} openMicrophone={openMicrophone}
    onManagementChange={onManagementChange} onReviewChange={onReviewChange} onUse={onUse} {...state.options}/>);
}
render();
