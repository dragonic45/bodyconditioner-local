import { useEffect, useRef } from 'react';
import { BookOpen } from '@phosphor-icons/react';
import { bindUserManual } from './manual/user-manual.js';
import manual from './manual/user-manual.json';
import './manual/user-manual.css';

export function UserManualButton() {
  const trigger = useRef(null);
  useEffect(() => bindUserManual(trigger.current, {
    container: trigger.current.closest('.staff-app'),
    data: manual,
    assetsBase: import.meta.env.BASE_URL,
  }), []);
  return <button ref={trigger} type="button" className="user-manual-trigger" aria-haspopup="dialog"><BookOpen size={21} /><span>사용설명서</span></button>;
}
