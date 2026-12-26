import { useState } from 'react';
import { Microphone, Waveform, ListChecks } from '@phosphor-icons/react';
import { useConsultationOptions } from './domain/consultationOptions.js';
import { LOCAL_DISTRIBUTION } from './domain/appEdition.js';
import { liveCaptionClient } from './native/liveCaptionClient.js';
import './consultationSettings.css';

const features = [
  ['recording', '상담 녹음', 'PC에서 직접 시작한 녹음의 원음을 보관합니다.', Microphone],
  ['transcription', '실시간 자막 (STT)', '녹음하는 동안 이 PC에서 음성을 글로 바꿉니다.', Waveform],
  ['assistance', '관리케이스 AI 보조', '이 PC에서 확정 자막과 질문 목록을 대조해 추가 질문을 추천합니다.', ListChecks],
];

export function ConsultationSettings({ actor }) {
  const options = useConsultationOptions(actor, true);
  const [notice, setNotice] = useState(null);
  const title = LOCAL_DISTRIBUTION ? '상담 녹음 사용' : '녹음과 AI 사용';
  return <section className="settings-card consultation-settings" aria-label={title + ' 설정'}>
    <div className="settings-card-heading">
      <div><h2>{title}</h2><p>{LOCAL_DISTRIBUTION ? '이 PC에서 현재 직원의 설정으로 저장됩니다.' : '이 PC · 현재 매장 · 내 계정에 자동 저장됩니다.'}</p></div>
    </div>
    <div className="consultation-choices">
      {(LOCAL_DISTRIBUTION ? features.slice(0, 1) : features).map(([key, name, help, Icon]) => {
        const locked = key === 'transcription' && !options.recording;
        return <label key={key} className="consultation-choice" data-checked={options[key]}>
          <Icon aria-hidden="true" size={21} weight="duotone" />
          <span><strong>{name}</strong><small>{locked ? '상담 녹음을 켜면 선택할 수 있습니다.' : help}</small></span>
          <input type="checkbox" aria-label={name} checked={options[key]} disabled={locked || options.unavailable}
            onChange={event => {
              const checked = event.target.checked;
              const ok = options.change(key, checked);
              // Release idle recognition workers only. The hub protects active
              // sessions and checks the mode again at the next start.
              if (!LOCAL_DISTRIBUTION && ok && !checked && key !== 'assistance') {
                void liveCaptionClient.desk({ action: 'ready', transcriptionEnabled: false }).catch(() => {});
              }
              setNotice({ ok, text: ok ? name + (checked ? ' 켬' : ' 끔') + ' · 저장됨' : '설정을 저장하지 못했습니다. 이 PC의 저장 공간을 확인해 주세요.' });
            }} />
        </label>;
      })}
    </div>
    <p className="consultation-footnote">{LOCAL_DISTRIBUTION ? '다음 녹음부터 적용됩니다. 이전 기록은 유지됩니다.' : '녹음과 자막은 다음 녹음부터 적용됩니다. 이전 기록은 유지됩니다.'}</p>
    <div className="consultation-feedback" role={options.unavailable || notice?.ok === false ? 'alert' : 'status'}>
      {options.unavailable ? (LOCAL_DISTRIBUTION ? '설정을 읽지 못해 새 녹음을 껐습니다.' : '설정을 읽지 못해 새 녹음과 AI 보조를 껐습니다.') : notice?.text}
    </div>
  </section>;
}
