import { useState } from 'react';
import { Microphone, Waveform, ListChecks } from '@phosphor-icons/react';
import { useConsultationOptions } from './domain/consultationOptions.js';
import { PC_STT_PREVIEW } from './domain/localRuntime.js';
import { LOCAL_DISTRIBUTION } from './domain/appEdition.js';
import { liveCaptionClient } from './native/liveCaptionClient.js';
import './consultationSettings.css';

const recordingFeature =
  ['recording', '상담 녹음', 'PC에서 직접 시작한 녹음의 원음을 보관합니다.', Microphone];
const features = LOCAL_DISTRIBUTION && !PC_STT_PREVIEW ? [recordingFeature] : [
  recordingFeature,
  ['transcription', '실시간 자막 (STT)', '녹음하는 동안 이 PC에서 음성을 글로 바꿉니다.', Waveform],
  ['assistance', PC_STT_PREVIEW ? '상담 보조' : '관리케이스 AI 보조', PC_STT_PREVIEW
    ? '추가 질문을 제안하고, 확인한 내용으로 관리 방향과 차팅 초안을 준비합니다. 외부 전송은 없습니다.'
    : '이 PC에서 확정 자막과 질문 목록을 대조해 추가 질문을 추천합니다.', ListChecks],
];

export function ConsultationSettings({ actor }) {
  const options = useConsultationOptions(actor, true);
  const [notice, setNotice] = useState(null);
  const title = PC_STT_PREVIEW ? 'PC 녹음과 자막' : LOCAL_DISTRIBUTION ? '상담 녹음 사용' : '녹음과 AI 사용';
  return <section className="settings-card consultation-settings" aria-label={title + ' 설정'}>
    <div className="settings-card-heading">
      <div><h2>{title}</h2><p>{LOCAL_DISTRIBUTION ? '이 PC에서 현재 직원의 설정으로 저장됩니다.' : '이 PC · 현재 매장 · 내 계정에 자동 저장됩니다.'}</p></div>
    </div>
    <div className="consultation-choices">
      {features.map(([key, name, help, Icon]) => {
        const locked = key === 'transcription' && !options.recording || PC_STT_PREVIEW && key === 'assistance' && !options.transcription;
        return <label key={key} className="consultation-choice" data-checked={options[key]}>
          <Icon aria-hidden="true" size={21} weight="duotone" />
          <span><strong>{name}</strong><small>{locked ? (PC_STT_PREVIEW && key === 'assistance' ? '실시간 자막을 켜면 선택할 수 있습니다.' : '상담 녹음을 켜면 선택할 수 있습니다.') : help}</small></span>
          <input type="checkbox" aria-label={name} checked={options[key]} disabled={locked || options.unavailable}
            onChange={event => {
              const checked = event.target.checked;
              const ok = options.change(key, checked);
              // Release idle recognition workers only. The hub protects active
              // sessions and checks the mode again at the next start.
              if ((!LOCAL_DISTRIBUTION || PC_STT_PREVIEW) && ok && !checked && key !== 'assistance') {
                void liveCaptionClient.desk({ action: 'ready', transcriptionEnabled: false }).catch(() => {});
              }
              setNotice({ ok, text: ok ? name + (checked ? ' 켬' : ' 끔') + ' · 저장됨' : '설정을 저장하지 못했습니다. 이 PC의 저장 공간을 확인해 주세요.' });
            }} />
        </label>;
      })}
    </div>
    <p className="consultation-footnote">{PC_STT_PREVIEW ? '검수판 · 자막은 PC 마이크 전용입니다. 녹음 전 동의가 필요합니다. 원음만 남기려면 자막을 끄세요.' : LOCAL_DISTRIBUTION ? '다음 녹음부터 적용됩니다. 이전 기록은 유지됩니다.' : '녹음과 자막은 다음 녹음부터 적용됩니다. 이전 기록은 유지됩니다.'}</p>
    {LOCAL_DISTRIBUTION && !PC_STT_PREVIEW && <div className="consultation-microphone">
      <label>기본 마이크
        <select value={options.microphone} disabled={options.unavailable || !options.recording}
          onChange={event => {
            const ok = options.change('microphone', event.target.value);
            setNotice({ ok, text: ok ? '기본 마이크를 저장했습니다. 진행 중인 녹음은 그대로 유지됩니다.' : '기본 마이크를 저장하지 못했습니다.' });
          }}>
          {options.microphone === 'choose' && <option value="choose">직접 선택해 주세요</option>}
          <option value="auto">등록된 태블릿 우선</option>
          <option value="tablet">태블릿만 자동 선택</option>
          <option value="pc">이 PC 마이크</option>
        </select>
      </label>
      <p>{options.microphone === 'auto' ? '태블릿이 목록에 없을 때만 이 PC를 미리 선택합니다. ' : ''}
        태블릿이 여러 대면 차팅에서 사용할 기기를 선택하세요. 녹음 동의를 확인하고 시작을 눌러야 마이크가 켜집니다.</p>
      <details><summary>태블릿 마이크 준비 방법</summary>
        <ol><li>매장 Wi-Fi에 연결한 태블릿에서 설정 → 애플리케이션 → 바디컨디셔너 로컬 → 권한 → 마이크 → 앱 사용 중에만 허용을 선택하세요.</li>
          <li>태블릿에서 설문을 제출하고 상담 대기 화면을 유지하세요.</li>
          <li>PC에서 설문을 해당 고객에게 연결하고 저장된 방문의 차팅을 여세요.</li>
          <li>상담 녹음에서 태블릿 마이크 준비 상태를 확인하세요. 시작·일시정지·재개·종료는 PC에서 하며 원음도 PC에 저장됩니다.</li></ol>
      </details>
    </div>}
    <div className="consultation-feedback" role={options.unavailable || notice?.ok === false ? 'alert' : 'status'}>
      {options.unavailable ? (LOCAL_DISTRIBUTION ? '설정을 읽지 못해 새 녹음을 껐습니다.' : '설정을 읽지 못해 새 녹음과 AI 보조를 껐습니다.') : notice?.text}
    </div>
  </section>;
}
