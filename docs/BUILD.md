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
| `android-inputs` | Android 0.3.100 고지를 검증하는 고정 입력입니다. 앱과 함께 체크아웃하세요. |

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
$env:BC_LOCAL_ANDROID_APK = 'C:\Download\Android\BodyConditioner-Local-0.3.100-1155-arm64.apk'
npm run tauri:build:local
```

일반적인 출력 위치는 `app/src-tauri/target/release/bundle/nsis`입니다. 별도 `CARGO_TARGET_DIR`을 사용하면 그 폴더 아래에 생성됩니다. 공개판에는 USB 설치용 플랫폼 도구와 음성 모델을 묶지 않습니다. APK는 직접 기기로 옮겨 설치할 수 있습니다.

## Android 변경 시

배포 ZIP의 Android 파일은 같은 로컬판의 기존 서명 APK를 사용합니다. 저장소에는 서명 키, 기기 등록 정보, 개발 PC에 종속된 Gradle 설정이나 실행 바이너리가 없습니다. 독립적으로 변경할 때는 다음을 구분하세요.

- `npm run build:android:web`은 Android용 웹 자산을 만듭니다. 네이티브 작업에는 Android SDK 36, NDK, JDK 17, Rust Android ARM64 타깃과 프로젝트의 Tauri CLI가 필요합니다.
- Gradle은 8.14.3을 기준으로 합니다. 새 작업 폴더에서 Tauri Android의 로컬 경로 설정과 Gradle wrapper를 준비하고, 기존 Kotlin 소스와 `bcLocalOnly=true` 설정을 확인하세요. 자동 초기화가 기존 소스를 덮어쓰지 않도록 변경 전후를 대조하세요.
- 별도 제작자의 앱은 자체 설치 식별자와 서명 키를 사용하세요. PC 동봉용 APK를 바꿀 때는 `src-tauri/platform-release.json`의 참조와 앱 식별자 검사, 고지 산출물도 새 빌드에 맞게 갱신하고 서명 확인을 유지하세요. 원본 서명 키는 제공하지 않습니다.
- 첫 공개 검수에서 Windows 설치 파일은 이 소스로 빌드했습니다. Android는 고정 APK를 사용했으며 이 저장소에서 서명 APK를 새로 만드는 전 과정은 검증하지 않았습니다.

## 검증 범위

로컬 허브에는 인증 결과가 유실된 매장 첫 설정, 직원별 권한과 재로그인, 원음의 동의·중단·재개를 확인하는 검사가 있습니다. 합성 자료로 진행한 계약 검사 17개, 화면 검사 13개를 통과했습니다. 추출한 허브로 재검사한 10개는 이 가운데 일부입니다.

첫 설정부터 직원 로그인까지의 브라우저 검수는 패키지와 같은 웹 자산, 설치본에서 꺼낸 허브, 테스트용 네이티브 연결로 진행했습니다. 실제 다른 Windows PC의 설치와 물리 기기 조합 확인은 별도입니다. 실제 매장 자료로 테스트하지 마세요.
