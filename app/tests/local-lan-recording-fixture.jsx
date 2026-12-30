import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChartDocumentWorkspace } from '../src/charting/ChartDocumentWorkspace.jsx';
import { ConsultationSettings } from '../src/ConsultationSettings.jsx';
import { consultationKey } from '../src/consultationOptions.js';
import '../src/styles.css';

const actor = { id: 'synthetic-staff', storeId: 'synthetic-store', authenticated: true, role: 'director' };
const customer = { id: 'synthetic-customer', name: '가상 고객', storeId: actor.storeId };
const visit = { id: 'synthetic-visit', customerId: customer.id, visitedAt: '2026-12-20T12:00:00Z',
  selfIntakeSource: { id: 'synthetic-receipt' } };
const previous = JSON.stringify({ recording: true, transcription: true, assistance: true });
localStorage.setItem(consultationKey(actor), previous);
const state = window.recordingCheck = { calls: [], loads: [], writes: [], previous, key: consultationKey(actor) };
// No real microphone or browser audio hardware is used. The tail frame is emitted only on flush.
Object.defineProperty(navigator, 'mediaDevices', { value: { async getUserMedia() {
  const track = { enabled: false, stop() { this.enabled = false; } };
  return { getTracks: () => [track], getAudioTracks: () => [track] };
} } });
const node = () => ({ connect: () => node(), disconnect() {} });
window.AudioContext = class {
  sampleRate = 16000;
  audioWorklet = { async addModule() {} };
  createMediaStreamSource() { return node(); }
  createGain() { return { ...node(), gain: {} }; }
  async resume() {}
  async close() {}
};
window.AudioWorkletNode = class {
  connect = node;
  disconnect() {}
  port = { postMessage() {
    this.onmessage({ data: { samples: new Int16Array([1, 2]) } });
    this.onmessage({ data: { finished: true } });
  } };
};
const notebook = {
  async load(id, author, scope) { state.loads.push(scope); return null; },
  async save(id, author, value, scope) { state.writes.push(scope); },
};
let phase = 'stopped', captureId = 'original', sequence = 0;
const status = () => ({ id: 'original', phase, captureId, sequence, transcriptionEnabled: false,
  audioState: phase === 'stopped' ? 'saved' : 'empty' });
const captionClient = {
  async desk(request) {
    state.calls.push(request);
    if (request.action === 'ready') return { available: true, transcriptionEnabled: false };
    if (request.action === 'devices') return { devices: [{ kind: 'pc', id: 'pc', label: '이 PC' }, ...(state.tablets ?? [])] };
    if (request.action === 'tablet-status') return { state: state.tabletState ?? 'waiting' };
    if (request.action === 'open') phase = 'offered';
    else if (request.id !== 'original') throw Error('Incorrect recording ID');
    else if (request.action === 'pause') phase = 'stopping';
    else if (request.action === 'resume') { phase = 'offered'; captureId = 'resumed'; sequence = 0; }
    else if (request.action === 'end') phase = 'stopped';
    else if (request.action !== 'read') throw Error('Unexpected synthetic request');
    return status();
  },
  async capture(request) {
    state.calls.push(request);
    if (request.id !== captureId) throw Error('Incorrect stream ID');
    if (request.action === 'claim') phase = 'recording';
    else if (request.action === 'frame') {
      if (phase !== 'recording' || request.sequence !== sequence + 1) throw Error('Lost final frame');
      sequence++;
    } else if (request.action === 'release') phase = phase === 'stopping' ? 'paused' : 'stopped';
    else if (request.action !== 'heartbeat') throw Error('Unexpected synthetic request');
    return { id: captureId, phase, sequence };
  },
};
const liveChartClient = { async exchange() { return { previews: [], serverSeq: 1 }; } };
createRoot(document.getElementById('root')).render(<>
  <ConsultationSettings actor={actor} />
  <div style={{ height: 700 }}>
    <ChartDocumentWorkspace customer={customer} actor={actor} origin="pc" pcCompact visits={[visit]} visitId={visit.id}
      notebook={notebook} voice={{ supported: true, platform: 'windows', recording: false, captionClient }}
      liveChartClient={liveChartClient} />
  </div>
</>);
