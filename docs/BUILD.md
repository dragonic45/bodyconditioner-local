# 소스에서 확인하기

## 프로젝트 구성

| 위치 | 역할 |
| --- | --- |
| `app/src` | React 화면, 차팅, 설문, 장부, 직원 PIN과 저장 상태 |
| `app/src-tauri/src` | Windows 로컬 실행과 저장 경로, 허브 기동, 네이티브 연결 |
| `app/server/local-hub` | 같은 매장 안의 PC와 Android 기기 사이의 승인·권한·동기화 및 원음 저장 |
| `app/server/headquarters` | 이전 코드에서 공유하던 로컬 권한 판정, 보관 및 형식 검증 모듈. 본사 서버 실행 구성은 없습니다. |
| `app/src-tauri/gen/android` | Android 네이티브 소스와 Gradle 설정 |
| `app/scripts` | 로컬 허브 패키징, 런타임 의존 관계 및 제3자 고지 확인 |
| `android-inputs` | Android 0.3.110 고지를 검증하는 고정 입력입니다. 앱과 함께 체크아웃하세요. |

## 깨끗한 폴더에서 시작

첫 공개판의 Windows 검수에는 Node.js 24.16.0, npm 11.13.0, Rust 1.98.0 MSVC x64, Visual Studio C++ 빌드 도구, Microsoft Edge를 사용했습니다. 파일 단위 해시 검사가 있어 줄 바꿈 자동 변환을 피합니다.

```powershell
git clone https://github.com/dragonic45/bodyconditioner-local.git
Set-Location bodyconditioner-local/app
npm ci --ignore-scripts --no-fund --no-audit
npm run check:hub
npm test
npm run test:ui
npm run build
```

- UI 검사는 기본적으로 설치된 Edge를 사용합니다. 가상 자료와 테스트용 마이크 입력을 사용합니다. 일반 회귀 검사와 UI 검사를 각각 실행하세요.
- `npm run dev`는 개발용 웹 화면을 로컬에서 엽니다. 일반 브라우저만으로는 Windows 저장소, 기기 승인, 마이크 연결을 전부 사용할 수 없습니다.
- `npm run build`는 웹 자산을 `app/dist/store-local`에 만듭니다. 데이터 형식과 고지를 검사하며 로컬판 모드로 빌드합니다.

## Windows 설치 파일 만들기

[공개 시험판 설치 ZIP](https://github.com/dragonic45/bodyconditioner-local/releases)을 풀어 Android 폴더의 APK를 준비하세요. PC가 휴대기기에 전달하는 파일의 식별자·서명·크기를 고정하므로 같은 판본이 필요합니다. Android SDK Build Tools 36.0.0과 JDK 17, Windows용 Rust·C++ 도구, WebView2 및 Tauri NSIS 제작 환경도 필요합니다. Node 실행 파일 옆에 공식 배포판의 LICENSE가 있어야 합니다.

```powershell
# app 폴더에서 본인의 실제 경로로 바꿔 실행합니다.
$env:ANDROID_HOME = 'C:\Android\Sdk'
$env:JAVA_HOME = 'C:\Java\jdk-17'
$env:BC_LOCAL_ANDROID_APK = 'C:\Download\Android\BodyConditioner-Local-0.3.110-1165-arm64.apk'
npm run tauri:build:local
```

일반적인 출력 위치는 `app/src-tauri/target/release/bundle/nsis`입니다. 별도 `CARGO_TARGET_DIR`을 사용하면 그 폴더 아래에 생성됩니다. 공개판에는 USB 설치용 플랫폼 도구와 음성 모델을 묶지 않습니다. APK는 직접 기기로 옮겨 설치할 수 있습니다.

## Android 변경 시

배포 ZIP의 Android 파일은 같은 로컬판의 기존 서명 APK를 사용합니다. 저장소에는 서명 키, 기기 등록 정보, 개발 PC에 종속된 Gradle 설정이나 실행 바이너리가 없습니다. 독립적으로 변경할 때는 다음을 구분하세요.

- `npm run build:android:web`은 Android용 웹 자산을 만듭니다. 네이티브 작업에는 Android SDK 36, NDK, JDK 17, Rust Android ARM64 타깃과 프로젝트의 Tauri CLI가 필요합니다.
- Gradle은 8.14.3을 기준으로 합니다. 새 작업 폴더에서 Tauri Android의 로컬 경로 설정과 Gradle wrapper를 준비하고, 기존 Kotlin 소스와 `bcLocalOnly=true` 설정을 확인하세요. 자동 초기화가 기존 소스를 덮어쓰지 않도록 변경 전후를 대조하세요.
- 별도 제작자의 앱은 자체 설치 식별자와 서명 키를 사용하세요. PC 동봉용 APK를 바꿀 때는 `src-tauri/platform-release.json`의 참조와 앱 식별자 검사, 고지 산출물도 새 빌드에 맞게 갱신하고 서명 확인을 유지하세요. 원본 서명 키는 제공하지 않습니다.
- 첫 공개 검수에서 Windows 설치 파일은 이 소스로 빌드했습니다. Android는 고정 APK를 사용했으며 이 저장소에서 서명 APK를 새로 만드는 전 과정은 검증하지 않았습니다.

## 로컬판을 수정할 때

- PC와 Android는 모두 `store-local` 모드로 화면을 만듭니다. `src/connected/` 아래의 연결용 코드는 공통 개발 이력을 보존하기 위해 분리해 두었습니다. 로컬판에 본사 로그인이나 구독·AI 크레딧 화면이 다시 포함되면 `scripts/lib/localBundleBoundary.mjs`에서 빌드를 중단합니다.
- 직원 로그인, 기기 등록, 장부 작성 승인은 서로 다른 확인 절차입니다. 기기를 등록해도 PC 원장 권한이 휴대폰에 넘어가지 않습니다. 매장 구독과 고객이 매장에서 구입한 이용권·충전금도 구분합니다. 고객 장부와 수납·반환 기록은 유지합니다.
- Android에서 예약과 차트를 저장할 때는 등록된 기기의 현재 직원, 잠금 상태, 매장과 승인 정보를 확인합니다. 화면의 직원 정보만으로 저장 권한을 결정하지 마세요. 고객에게 기기를 넘겼거나 인증이 바뀌면 저장을 중단하고 초안을 보호합니다.
- 예전 빌드 폴더에 폐기한 모듈이 남아 있으면 허브 준비가 중단됩니다. 이전 폴더를 보존하고 빈 작업 폴더에서 새로 빌드하세요. 설치된 앱의 업무 자료를 지우거나 복구할 필요가 없습니다.
- 로컬판 도움말의 기준 파일은 `src/manual/local-manual.json`입니다. PC와 Android 빌드 결과에서 앱 안의 검색 결과와 인쇄용 `user-manual.html` 목차가 같은지 확인하세요.

## 검증 범위

로컬판 검사는 첫 매장 생성, 직원 PIN, 같은 요청의 재시도, 역할과 기기별 접근 거절, 원음 녹음의 동의와 중단·재개를 다룹니다. `npm test`와 `npm run test:ui`를 모두 실행하세요. 모의 기기로 실행한 검사는 실제 Wi-Fi 수신 상태와 Android 기기별 잠금·절전 동작까지 확인하지 않습니다.

담당 차트와 고객 화면을 수정했다면 다음 검사도 실행합니다. USB 복구 메뉴는 배포 구성에 플랫폼 도구가 명시돼 있고 필요한 파일이 모두 있을 때만 표시합니다.

```powershell
node --test tests/local-tablet-lobby.test.mjs tests/local-assigned-cursor.test.mjs tests/local-assigned-session.test.mjs tests/local-standby-handoff.test.mjs tests/local-lan-customer-standby-ui.test.mjs tests/local-usb-recovery.test.mjs
```

버전을 배포하기 전에는 PC 한 대와 서로 다른 Android 기기 두 대에서 가상 자료로 다음 동작을 확인합니다.

1. PC에서 매장을 설정하고 직원을 추가한 뒤 각 기기를 등록합니다. 직원 PIN을 입력하기 전에는 차팅이 열리지 않아야 합니다.
2. 태블릿에서 설문이나 장부를 작성하는 도중 직원 차팅으로 전환할 수 없는지 확인합니다. 제출을 마치고 대기 화면으로 돌아오면 직원 본인의 PIN으로 전환합니다.
3. 직원 화면에서 다른 담당 고객의 자료가 노출되지 않는지 확인합니다. 일반 동기화로 고객 차트를 편집하지 못하는지, PC에서 만든 원본이 그대로 유지되는지도 대조합니다.
4. 준비한 담당 차트는 PC 연결이 끊겼을 때 초안을 작성해 두고, 다시 연결한 뒤 직접 선택한 것만 반영합니다. 한 기기의 등록을 회수해도 다른 기기에 영향이 없어야 합니다.
5. 동의받은 가상 상담으로 PC에서 녹음을 시작·일시정지·재개·종료하고 같은 방문에 원음이 한 건 보관되는지 확인합니다.


## 외부 직원 연결을 시험할 때

기본값은 매장 네트워크 전용입니다. 빌드에 중계 주소나 접속 키를 넣지 마세요. 업무용 중계는 매장 관리자가 따로 구성합니다. 앱 실행 시에는 GitHub에서 공개 업데이트 정보를 조회합니다. 매장 PC의 데이터베이스, LAN 허브와 고객용 경로를 인터넷에 노출하지 마세요.

- PC와 휴대기기에서 같은 매장 등록과 직원 권한을 확인합니다. 최초 PIN 확인은 매장 네트워크에서 진행합니다. 외부 연결에서는 새 기기나 새 직원을 등록할 수 없어야 합니다.
- 고객 대기 화면과 장부·설문 요청은 매장 안에서만 처리합니다. 외부에서 직원이 확인할 수 있는 자료는 해당 직원의 담당 범위로 제한합니다.
- 중계가 없거나 연결이 끊긴 경우, 기기 등록 회수, PIN 변경, 중복 요청을 각각 시험하세요. 전송 결과가 불명확하면 PC의 기록과 요청 식별자를 확인합니다.


## 앱 업데이트 배포

[업데이트 형식과 배포 순서](../updates/README.md)를 확인하세요. 빌드만으로 공식 업데이트를 만들 수 없습니다. 자체 배포판에는 별도 앱 ID, 공개키와 배포 주소를 사용하세요. 앱에 개인키나 인증 토큰을 넣지 마세요.

## PC 녹음과 API 검사

`app`에서 아래 검사는 가상 데이터와 모의 응답을 사용합니다. 실제 키나 고객 파일을 넣지 마세요. 200분 분량의 합성 신호와 무음을 검사할 경우 임시 디스크 공간을 확보하세요.

```powershell
$env:BC_CHECK_LONG_RECORDING='1'
node --test --test-concurrency=1 tests/pc-api-header-browser.test.mjs tests/pc-api-hub.test.mjs tests/pc-api-range-browser.test.mjs tests/pc-api-range.test.mjs tests/pc-recording-history.test.mjs tests/consultation-assist-panel.test.mjs tests/consultation-assist.test.mjs tests/pc-stt-safety.test.mjs
```

`server/local-hub/pcApiDemo.pcm`은 연결 확인용으로 새로 작성한 가상 상담 문장을 합성한 약 11초 분량의 16 kHz 단일 채널 PCM입니다. 기기에 저장된 상담이나 마이크를 읽지 않습니다. 위 자동 검사와 달리 앱에서 원장이 직접 시작하는 연결 확인은 실제 API 요청이므로 비용이 발생합니다.
