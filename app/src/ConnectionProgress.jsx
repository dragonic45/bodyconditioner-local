import { useEffect, useState } from "react";
import "./connectionProgress.css";

export function ConnectionProgress({ label, slowMessage = "서버 응답이 늦어지고 있습니다. 결과가 확인되면 이 화면에 표시합니다." }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, [label]);
  return <div className="connection-progress">
    <div className="connection-progress-track" role="progressbar" aria-label={label}>
      <span aria-hidden="true" />
    </div>
    <div role="status" aria-live="polite" aria-atomic="true">
      <strong>{label}</strong>
      <p>{slow ? slowMessage
        : "처리가 끝나면 결과가 표시됩니다. 같은 버튼을 다시 누르지 않아도 됩니다."}</p>
    </div>
  </div>;
}
