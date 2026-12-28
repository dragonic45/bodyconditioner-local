# 공식 업데이트 배포 규약

대상은 Windows x64 로컬 차팅과 Android ARM64 공용 앱입니다. 앱은 실행 시 main 브랜치의 `updates/windows.json`과 `updates/android.json` 중 자기 플랫폼 파일만 가져옵니다. 일반 브라우저와 PC 보조 업무 창에서는 시작 조회를 생략합니다.

1. 같은 앱 식별자, 기존 자료·기기 등록 형식과 Android 서명자를 유지합니다. Windows 설치 파일과 그 안의 Android APK, 직접 제공하는 APK의 버전과 해시를 대조합니다. 기존 자료가 있는 환경에서 보존과 복구를 먼저 검증합니다.
2. GitHub Releases에 태그 `v<Windows 버전>-local.1`로 ZIP, 단독 EXE, APK 및 SHA256SUMS.txt를 올립니다. EXE와 APK는 검증한 ZIP 안의 파일과 각각 일치해야 합니다.
3. 플랫폼별 JSON 본문을 UTF-8 바이트로 한 번만 직렬화합니다. 업데이트용 별도 개인키로 SHA-256과 ECDSA P-256을 사용해 서명합니다. 서명은 ASN.1 DER 형식입니다. 확인키는 PC와 Android 소스에 고정되어 있습니다.
4. 가장 바깥 JSON에는 payload와 signature 문자열 두 개만 넣습니다. 각각 직렬화한 원문 바이트와 DER 서명 바이트를 표준 Base64로 인코딩하고 패딩을 유지합니다. 전체 크기는 16 KiB 이내입니다.
5. 공개 파일 주소와 실제 바이트를 대조한 뒤 두 배포 정보 파일을 main에 함께 반영합니다. 서로 다른 버전이거나 검증이 실패하면 반영하지 않습니다. 구버전에서 알림, 같은 버전에서 미표시, 이전 버전 제시와 변조 거절, 다운로드 취소 후 계속 사용을 확인합니다.
6. 잘못된 안내가 발견되면 이전에 검증된 서명 문서로 복원합니다. 이미 설치된 앱에는 낮은 버전을 덮어쓰지 않습니다. 필요한 수정은 버전을 높여 배포합니다. 업데이트 키를 잃으면 새 확인키를 담은 신뢰할 수 있는 설치 파일을 직접 배포해야 합니다.

| 본문 필드 | Windows | Android |
|---|---|---|
| schema | 1 | 1 |
| platform | windows | android |
| appId | kr.co.bodyconditioner.charting.local | kr.co.bodyconditioner.charting.demo.local |
| version | Windows 세 자리 버전 문자열 | Android 세 자리 버전 문자열 |
| versionCode | 0 | 증가하는 정수 |
| tag | 해당 Windows 태그 | 같은 Windows 태그 |
| file | BodyConditioner-Local-버전-x64-setup.exe | BodyConditioner-Local-버전-버전코드-arm64.apk |
| bytes | EXE의 정수 바이트 수 | APK의 정수 바이트 수 |
| sha256 | EXE 해시 소문자 64자리 | APK 해시 소문자 64자리 |

버전은 0.3.171과 같이 점으로 나눈 세 정수입니다. 앱은 고정한 저장소와 파일 이름으로 다운로드 주소를 만듭니다. 외부 URL, 경로, 실행 인수와 임의 명령은 배포 정보에 넣을 수 없습니다. 설치 동의와 OS의 설치 절차를 유지합니다.

Android 앱에는 APK 서명용 개인키가 필요하지 않습니다. 배포용 APK를 만드는 담당자만 기존 서명 키를 사용합니다. Windows 업데이트 서명과 Windows 코드 서명은 별도로 관리합니다.

저장소 루트에서 "node updates/verify.mjs"를 실행하면 두 서명과 버전 정보를 확인합니다. 배포 전에는 "node updates/verify.mjs 업데이트폴더 EXE파일 APK파일"로 실제 파일도 대조합니다.
