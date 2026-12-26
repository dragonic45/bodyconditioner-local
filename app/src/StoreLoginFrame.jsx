import { useId } from 'react';
import { Desktop, Storefront } from '@phosphor-icons/react';
import './storeLoginFrame.css';

// A static drawing. No customer image, motion sensor, network asset or animation.
function MovementLines() {
  const id = useId().replace(/[^a-z0-9]/gi, '');
  const sea = 'bc-sea-' + id, light = 'bc-light-' + id, ink = 'bc-ink-' + id;
  return <svg className="store-access-art" aria-hidden="true" focusable="false" viewBox="0 0 400 440" fill="none" preserveAspectRatio="xMidYMid slice">
    <defs>
      <linearGradient id={sea} x1=".1" y1=".1" x2=".9" y2="1">
        <stop stopColor="#57c8e7" /><stop offset=".56" stopColor="#238fdb" /><stop offset="1" stopColor="#1459c5" />
      </linearGradient>
      <linearGradient id={light} x1=".25" y1="0" x2=".7" y2="1">
        <stop stopColor="#cff5ff" /><stop offset=".72" stopColor="#72cdf3" /><stop offset="1" stopColor="#83bdf8" />
      </linearGradient>
      <linearGradient id={ink} x1="0" y1="0" x2=".45" y2="1">
        <stop stopColor="#1983cc" /><stop offset="1" stopColor="#113b8b" />
      </linearGradient>
    </defs>
    <circle cx="201" cy="207" r="144" fill="#fff" fillOpacity=".52"/>
    <circle cx="201" cy="207" r="160" stroke="#fff" strokeOpacity=".95"/>
    <circle cx="201" cy="207" r="179" stroke="#aacfee" strokeOpacity=".6" strokeDasharray="2 7"/>
    <path d="M-32 312C57 339 149 302 225 229S369 119 440 125V460H-32Z" fill={'url(#' + light + ')'} opacity=".82"/>
    <path d="M-35 320C85 317 132 250 180 199C246 128 302 78 431 85" stroke="#fff" strokeWidth="1.5"/>
    <path d="M-16 253C128 293 247 390 422 223V460H-16Z" fill={'url(#' + sea + ')'} opacity=".87"/>
    {Array.from({ length: 13 }, (_, i) => <path key={i} stroke="#fff" strokeWidth=".85" strokeOpacity={.38 - .015 * i}
      d={`M-5 ${258 + i * 8}C119 ${289 + 6 * i} 217 ${399 + i * 5} 423 ${222 + i * 9}`} />)}
    <path d="M-30 380C110 352 199 394 293 347C351 318 368 285 426 277V464H-30Z" fill={'url(#' + ink + ')'} opacity=".84" />
    <g transform="translate(-2 1)">
      <path d="M86 162C111 169 148 189 191 213C209 224 223 234 227 252C219 220 224 191 245 150C269 107 299 89 332 76C295 98 276 128 264 155C242 206 248 230 227 275C215 305 178 331 108 351C175 316 194 289 197 271C199 243 176 224 141 202C113 185 98 173 86 162Z" fill="#fff" opacity=".9"/>
      <path d="M72 147C102 159 170 168 209 205C221 218 225 234 224 250C214 304 147 330 90 343C145 313 178 290 180 259C182 216 115 203 72 147Z" fill={'url(#' + ink + ')'}/>
      <path d="M205 196C191 131 241 82 336 62C239 111 243 164 229 228C224 214 216 204 205 196Z" fill={'url(#' + sea + ')'}/>
      <path d="M233 250C260 269 273 294 279 326C257 294 240 287 218 279Z" fill={'url(#' + ink + ')'}/>
      <circle cx="161" cy="134" r="28" fill={'url(#' + sea + ')'}/>
    </g>
  </svg>;
}

export function StoreLoginFrame({ enabled, mode, storeLabel, children }) {
  if (!enabled) return children;
  const isNew = mode === 'setup';
  const Place = !isNew && storeLabel ? Storefront : Desktop;
  return <div className="store-access" data-entry-screen={mode}>
    <div className="store-access-layout">
      <aside className="store-access-identity" aria-label="바디컨디셔너 차팅 프로그램">
        <header>
          <img src="/assets/site-renewal-20261121/bodyconditioner-blue.png" alt="" width="62" height="48" />
          <div><strong>바디컨디셔너</strong><span>차팅 프로그램</span></div>
        </header>
        <MovementLines />
        <div className="store-access-device">
          <Place aria-hidden="true" size={21} />
          <div><strong>{isNew ? '매장 PC 연결' : storeLabel || '매장 PC'}</strong><span>{mode === 'local' ? '매장 내 연결' : '매장 개발판'}</span></div>
        </div>
      </aside>
      <div className="store-access-body">{children}</div>
    </div>
  </div>;
}
