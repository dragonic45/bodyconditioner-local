import { CUSTOMER_SELF_INTAKE_VERSION, selfIntakeQuestions } from './customerSelfIntake.js';

// Wording changes require a new version. Keep the old catalog when accepting old forms.
export const SELF_INTAKE_QUESTION_VERSION = 1;
export const SELF_INTAKE_LANGUAGES = Object.freeze(['ko', 'en', 'ja']);
const translations = {
  en: {
    skin: {
      cleansers: ['What do you use to wash your face?', {water:'Water only',foam:'Cleansing foam',gel:'Gel or milk cleanser',oil:'Cleansing oil or balm','cleansing-water':'Cleansing water',soap:'Soap',other:'Other',unknown:'Not sure'}],
      'cleansing-frequency': ['How often do you wash your face?', {once:'Once a day',twice:'Twice a day',more:'Three or more times a day',varies:'It varies'}],
      tightness: ['Does your skin feel tight after washing?', {none:'Rarely',sometimes:'Sometimes',often:'Often',unknown:'Not sure'}],
      products: ['What do you use after washing your face?', {toner:'Toner',serum:'Essence or serum',lotion:'Lotion',cream:'Cream',oil:'Face oil',sunscreen:'Sunscreen',none:'Nothing',other:'Other'}],
      'skin-concerns': ['What concerns you about your skin?', {dry:'Dryness or tightness',oily:'Oiliness',texture:'Texture',red:'Redness',breakout:'Breakouts',pigment:'Dullness or pigmentation',other:'Other'}],
      habits: ['Which habits apply to you?', {makeup:'Makeup',sunscreen:'Using sunscreen',exfoliate:'Exfoliating',mask:'Using face masks','hot-water':'Washing with hot water',none:'None in particular'}],
    },
    body: {
      concerns: ['Where do you feel discomfort?', {face:'Face',tmj:'Jaw joint',neck:'Neck or shoulders',back:'Back or lower back',pelvis:'Pelvis or legs',other:'Other'}],
      goals: ['What would you like from this session?', {comfort:'Relief from discomfort',balance:'Body balance',relax:'Relaxation and rest',movement:'Easier movement',other:'Other'}],
      pressure: ['What pressure do you prefer?', {light:'Gentle',medium:'Medium',firm:'Firm',discuss:'Decide after consultation'}],
      preferredCare: ['What types of care do you prefer?', {manual:'Manual care',stretch:'Stretching',warm:'Warmth',discuss:'Decide after consultation'}],
    },
  },
  ja: {
    skin: {
      cleansers: ['洗顔に何を使っていますか？', {water:'水だけ',foam:'洗顔フォーム',gel:'ジェル・ミルククレンジング',oil:'クレンジングオイル・バーム','cleansing-water':'クレンジングウォーター',soap:'石けん',other:'その他',unknown:'よく分かりません'}],
      'cleansing-frequency': ['普段、洗顔はどのくらいしますか？', {once:'1日1回',twice:'1日2回',more:'1日3回以上',varies:'日によって異なります'}],
      tightness: ['洗顔後、肌がつっぱりますか？', {none:'ほとんどありません',sometimes:'ときどきあります',often:'よくあります',unknown:'よく分かりません'}],
      products: ['洗顔後に何を使っていますか？', {toner:'化粧水',serum:'エッセンス・美容液',lotion:'乳液',cream:'クリーム',oil:'フェイスオイル',sunscreen:'日焼け止め',none:'何も使いません',other:'その他'}],
      'skin-concerns': ['気になる肌の悩みを選んでください。', {dry:'乾燥・つっぱり',oily:'皮脂',texture:'キメ',red:'赤み',breakout:'吹き出物',pigment:'くすみ・色素沈着',other:'その他'}],
      habits: ['当てはまる習慣はありますか？', {makeup:'メイク',sunscreen:'日焼け止めの使用',exfoliate:'角質ケア',mask:'パックの使用','hot-water':'熱いお湯での洗顔',none:'特にありません'}],
    },
    body: {
      concerns: ['どの部位に不調を感じますか？', {face:'顔',tmj:'顎関節',neck:'首・肩',back:'背中・腰',pelvis:'骨盤・脚',other:'その他'}],
      goals: ['今回のケアで何を希望しますか？', {comfort:'不快感の緩和',balance:'体のバランス',relax:'緊張の緩和・休息',movement:'動きやすさの改善',other:'その他'}],
      pressure: ['好みの圧の強さはどのくらいですか？', {light:'やさしく',medium:'普通',firm:'強め',discuss:'相談して決めます'}],
      preferredCare: ['希望するケアを選んでください。', {manual:'手技',stretch:'ストレッチ',warm:'温熱',discuss:'相談して決めます'}],
    },
  },
};

const copy = {
  ko: {
    title:'편하게 상담 내용을 남겨 주세요', steps:['관리 선택','관리 습관·불편 부위','확인·제출'], order:'작성 순서',
    choose:'어떤 상담을 원하시나요?', skin:'피부관리', body:'체형관리', skinHelp:'세안 용품·화장품·피부관리 습관', bodyHelp:'불편 부위·관리 선호·몸 그림 표시',
    skip:'잘 모르는 질문은 건너뛰고 직원과 이야기하셔도 됩니다.', skinSection:'피부관리 습관', bodySection:'체형관리 요청', multiple:'여러 개 선택', single:'한 개 선택', optional:'선택',
    products:'제품 이름이나 더 알려 주실 습관', productsHint:'기억나는 제품 이름만 적어도 괜찮습니다.', notes:'직원에게 전하고 싶은 말씀',
    markTitle:'불편한 곳을 그림에 표시해 주세요', front:'앞면', back:'뒷면', undo:'마지막 표시 취소', map:'몸 그림 불편 부위 표시', frontAlt:'몸 앞면: 불편한 곳을 누르세요', backAlt:'몸 뒷면: 불편한 곳을 누르세요', mark:'불편 부위 표시', markCount:'그림 표시 {count}곳 · 위의 부위 선택으로도 남길 수 있습니다.',
    review:'여기까지 작성하셨습니다', profileSection:'인적사항 나중에 입력·제출', profileHelp:'이름·생년월일·연락처·직업은 지금 쓰지 않으셔도 됩니다. 직원이 상담 후 연결할 수 있습니다.', profileShow:'원하면 인적사항도 입력하기', profileHide:'인적사항 접기', fields:{name:'이름',birth:'생년월일',phone:'연락처',job:'직업'},
    consentTitle:'작성 내용 보관 확인', retentionTitle:'보관기간과 삭제 안내', signer:'작성자', self:'본인 · 만 14세 이상', guardian:'만 14세 미만 고객의 법정대리인', guardianName:'법정대리인 성명', previous:'이전', next:'다음',
    submit:'작성 내용 제출 · 인적사항은 나중에 가능', busy:'매장 PC에 보관 중…', retry:'같은 요청의 저장 결과 확인',
    storeConsent:{notice:'선택한 관리 습관·불편 부위와 메모는 상담을 위해 이 매장 PC에 보관하며 본사로 보내지 않습니다. 수납 장부나 직원의 차트를 바꾸지 않습니다.',care:'작성한 상담 내용의 매장 보관에 동의합니다.',health:'불편 부위·피부 고민·관련 메모의 민감정보 보관에 별도로 동의합니다.',healthHelp:'위 내용을 적지 않고 세안·화장품 습관만 남기는 경우에는 별도 동의 없이 제출할 수 있습니다.',retention:'상담 목적의 선택·메모·그림 표시와 선택 입력한 인적사항을 이 매장 PC에 보관합니다. 관련 마지막 관리일과 이용권 종료일 중 늦은 날부터 3년 기준으로 관리하며, 날짜가 정해지지 않은 상담은 직원이 보관 상태를 확인합니다. 내용 삭제는 직원에게 요청할 수 있습니다.'},
    previewConsent:{notice:'가상 자료로 동의 절차를 확인하는 화면입니다. 답변은 이 화면에서만 확인하며 매장이나 서버로 보내지 않습니다.',care:'가상 자료로 상담 내용 보관 동의 절차를 확인합니다.',health:'가상 자료로 민감정보 별도 동의 절차를 확인합니다.',healthHelp:'불편 부위·피부 고민·관련 메모를 작성했다면 별도 동의 절차도 확인해 주세요.',retention:'이 미리보기는 자료를 저장하지 않습니다. 새로 작성하거나 화면을 닫으면 답변이 사라집니다. 실제 임시 보관기간과 운영 안내는 아직 정하지 않았습니다.'},
    preview:{title:'고객 설문 미리보기', badge:'가상 자료 전용', notice:'실제 고객정보는 입력하지 마세요. 설치·로그인 없이 작성 흐름을 확인할 수 있으며 외부로 전송하지 않습니다.',store:'가상 매장',submit:'가상 작성 확인',busy:'작성 내용 확인 중…',complete:'가상 작성 확인을 마쳤습니다',completeHelp:'매장이나 서버에 전송하거나 보관하지 않았습니다. 아래는 이번 화면에서 확인한 가상 답변입니다.',reset:'새로 작성',cancel:'작성 내용 지우기',confirm:'작성 중인 가상 답변을 지우고 새로 시작할까요?',empty:'선택 없음',noProfile:'인적사항 없이 작성했습니다.',summary:'작성 내용 확인',failed:'가상 작성 결과를 확인하지 못했습니다. 다시 확인해 주세요.'},
    errors:{text:'입력한 문장을 다시 확인해 주세요.',category:'피부관리 또는 체형관리를 선택해 주세요.',fields:'작성 항목을 다시 확인해 주세요.',categoryAnswers:'현재 관리 종류의 질문만 작성해 주세요.',answers:'선택한 답변을 다시 확인해 주세요.',exclusive:'없음·잘 모르겠어요·상담 후 선택은 다른 답변과 함께 고르지 않아도 됩니다.',marks:'몸 그림 표시를 다시 확인해 주세요.',birth:'생년월일을 확인하거나 나중에 입력해 주세요.',phone:'연락처를 확인하거나 나중에 입력해 주세요.',care:'상담 내용 보관 동의 절차를 확인해 주세요.',health:'불편 부위·피부 고민·메모의 별도 보관 동의를 확인하거나 해당 답변을 지워 주세요. 관리 습관만 남길 수 있습니다.',guardian:'만 14세 미만 고객은 법정대리인과 함께 작성해 주세요.',presentation:'설문 문구의 버전을 확인한 뒤 다시 작성해 주세요.'},
  },
  en: {
    title:'Tell us about your care needs',steps:['Choose care','Habits and discomfort','Review and submit'],order:'Steps',choose:'What would you like to discuss?',skin:'Skin care',body:'Body care',skinHelp:'Cleansers, products and skin care habits',bodyHelp:'Discomfort, preferences and body markings',skip:'You can skip questions you are unsure about and discuss them with staff.',skinSection:'Skin care habits',bodySection:'Body care preferences',multiple:'Choose any that apply',single:'Choose one',optional:'Optional',products:'Product names or other habits',productsHint:'Write only the product names you remember.',notes:'Anything else you would like to tell us',
    markTitle:'Mark any areas of discomfort',front:'Front',back:'Back',undo:'Undo last mark',map:'Mark areas of discomfort on the body',frontAlt:'Front of body: tap an area of discomfort',backAlt:'Back of body: tap an area of discomfort',mark:'Discomfort mark',markCount:'{count} marks · You can also use the area choices above.',review:'Ready to review',profileSection:'Optional details and submission',profileHelp:'You can leave your name, date of birth, phone and occupation blank. Staff can link this form after speaking with you.',profileShow:'Add personal details if you wish',profileHide:'Hide personal details',fields:{name:'Name',birth:'Date of birth',phone:'Phone',job:'Occupation'},consentTitle:'Confirm how your answers are kept',retentionTitle:'Retention and deletion',signer:'Completed by',self:'Myself · age 14 or older',guardian:'Legal guardian of a child under 14',guardianName:'Legal guardian’s name',previous:'Previous',next:'Next',submit:'Submit · personal details are optional',busy:'Saving on the store PC…',retry:'Check the same submission again',
    storeConsent:{notice:'Your care habits, areas of discomfort and notes are kept on this store’s PC for consultation and are not sent to headquarters. This does not change the payment ledger or staff charts.',care:'I agree to this store keeping my consultation answers.',health:'I separately agree to the storage of sensitive information about discomfort, skin concerns and related notes.',healthHelp:'If you only record cleansing and product habits without this information, separate sensitive-information consent is not required.',retention:'Consultation answers, notes, markings and optional personal details are kept on this store’s PC. The existing retention guideline is three years from the later of the relevant last care date or pass end date. Staff review consultations without a reference date. Ask staff to request deletion.'},
    previewConsent:{notice:'This preview uses fictional information to demonstrate the consent steps. Answers stay on this screen and are not sent to a store or server.',care:'I am checking the consultation storage consent step with fictional information.',health:'I am checking the separate sensitive-information consent step with fictional information.',healthHelp:'If you enter discomfort, skin concerns or related notes, please also check the separate consent step.',retention:'This preview does not save your answers. Starting again or closing the page clears them. The actual temporary retention period and operating notice have not yet been decided.'},
    preview:{title:'Customer questionnaire preview',badge:'Fictional information only',notice:'Do not enter real customer information. Try the form without installation or login. Nothing is sent outside this page.',store:'Sample store',submit:'Check sample answers',busy:'Checking your answers…',complete:'Sample answers checked',completeHelp:'Nothing was sent to or saved by a store or server. These are the sample answers from this screen.',reset:'Start again',cancel:'Clear answers',confirm:'Clear these sample answers and start again?',empty:'Not selected',noProfile:'Completed without personal details.',summary:'Review your answers',failed:'We could not check the sample result. Please try again.'},
    errors:{text:'Please check the text you entered.',category:'Please choose skin care or body care.',fields:'Please check the form fields.',categoryAnswers:'Please answer only questions for the selected care type.',answers:'Please check the selected answers.',exclusive:'Choose none, not sure, or decide after consultation on its own.',marks:'Please check the body markings.',birth:'Please check your date of birth or leave it blank.',phone:'Please check your phone number or leave it blank.',care:'Please confirm the consultation storage consent step.',health:'Confirm separate consent for discomfort, skin concerns and notes, or remove those answers. You can keep only care habits.',guardian:'Children under 14 must complete this form with their legal guardian.',presentation:'Please check the questionnaire version and start again.'},
  },
  ja: {
    title:'お気軽にご相談内容をお聞かせください',steps:['ケアを選ぶ','習慣・気になる部位','確認・送信'],order:'記入の流れ',choose:'どのような相談をご希望ですか？',skin:'スキンケア',body:'ボディケア',skinHelp:'洗顔用品・化粧品・スキンケア習慣',bodyHelp:'気になる部位・ケアの好み・体の図への印',skip:'分からない質問は飛ばして、スタッフに相談してもかまいません。',skinSection:'スキンケア習慣',bodySection:'ボディケアの希望',multiple:'複数選択可',single:'1つ選択',optional:'任意',products:'商品名やその他の習慣',productsHint:'覚えている商品名だけでもかまいません。',notes:'スタッフに伝えたいこと',
    markTitle:'気になる部位に印を付けてください',front:'前面',back:'背面',undo:'最後の印を取り消す',map:'体の図に気になる部位を表示',frontAlt:'体の前面：気になる部位を押してください',backAlt:'体の背面：気になる部位を押してください',mark:'気になる部位の印',markCount:'印は{count}か所 · 上の部位選択でも記入できます。',review:'記入内容を確認しましょう',profileSection:'任意の個人情報・送信',profileHelp:'氏名・生年月日・電話番号・職業は空欄でもかまいません。相談後にスタッフがお客様の記録と関連付けます。',profileShow:'希望する場合は個人情報を入力',profileHide:'個人情報を閉じる',fields:{name:'氏名',birth:'生年月日',phone:'電話番号',job:'職業'},consentTitle:'記入内容の保管について',retentionTitle:'保管期間と削除について',signer:'記入者',self:'本人 · 14歳以上',guardian:'14歳未満のお客様の法定代理人',guardianName:'法定代理人の氏名',previous:'戻る',next:'次へ',submit:'送信 · 個人情報は後からでも可能',busy:'店舗のPCに保管中…',retry:'同じ送信の結果を確認',
    storeConsent:{notice:'ケア習慣・気になる部位・メモは相談のため、この店舗のPCに保管し、本社には送りません。会計台帳やスタッフのチャートは変更しません。',care:'記入した相談内容を店舗で保管することに同意します。',health:'気になる部位・肌の悩み・関連メモに含まれる機微情報の保管に別途同意します。',healthHelp:'これらを記入せず洗顔・化粧品の習慣だけを残す場合は、別途同意なしで送信できます。',retention:'相談内容・メモ・図の印・任意の個人情報を店舗のPCに保管します。既存の保管基準は、関連する最終ケア日と利用券終了日の遅い方から3年間です。基準日が未定の相談はスタッフが確認します。削除はスタッフにご相談ください。'},
    previewConsent:{notice:'架空の情報で同意手順を確認する画面です。回答はこの画面内だけで確認し、店舗やサーバーには送りません。',care:'架空の情報で相談内容の保管同意手順を確認します。',health:'架空の情報で機微情報の個別同意手順を確認します。',healthHelp:'気になる部位・肌の悩み・関連メモを記入した場合は、個別同意の手順も確認してください。',retention:'このプレビューでは回答を保存しません。最初からやり直すか画面を閉じると回答が消えます。実際の一時保管期間と運用案内は未定です。'},
    preview:{title:'お客様アンケートのプレビュー',badge:'架空の情報専用',notice:'実際のお客様情報は入力しないでください。インストール・ログインなしで記入の流れを確認できます。外部には送信しません。',store:'サンプル店舗',submit:'架空の回答を確認',busy:'記入内容を確認中…',complete:'架空の回答を確認しました',completeHelp:'店舗やサーバーへの送信・保存は行っていません。以下はこの画面で確認した架空の回答です。',reset:'最初から記入',cancel:'記入内容を消去',confirm:'記入中の架空の回答を消去して、最初から始めますか？',empty:'選択なし',noProfile:'個人情報なしで記入しました。',summary:'記入内容の確認',failed:'架空の回答を確認できませんでした。もう一度お試しください。'},
    errors:{text:'入力した文章を確認してください。',category:'スキンケアまたはボディケアを選んでください。',fields:'入力項目を確認してください。',categoryAnswers:'選択したケアの質問だけに回答してください。',answers:'選択した回答を確認してください。',exclusive:'なし・よく分かりません・相談して決めますは、他の選択肢と一緒に選ばないでください。',marks:'体の図の印を確認してください。',birth:'生年月日を確認するか空欄にしてください。',phone:'電話番号を確認するか空欄にしてください。',care:'相談内容の保管同意手順を確認してください。',health:'気になる部位・肌の悩み・メモの個別同意を確認するか、その回答を削除してください。ケア習慣だけでも記入できます。',guardian:'14歳未満のお客様は法定代理人と一緒に記入してください。',presentation:'アンケートの版を確認し、最初から記入してください。'},
  },
};

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const profileFirst = {
  ko:{steps:['기본정보·관리 선택','관리 습관·불편 부위','확인·제출'],identityTitle:'고객을 확인할 기본정보',identityHelp:'이름·생년월일·전화번호로 상담을 구분합니다. 입력이 어려운 항목은 비워 두고 직원에게 알려 주셔도 됩니다.',profileHelp:'처음 입력한 기본정보를 확인해 주세요. 내부 고객번호는 표시하지 않습니다.',profileShow:'기본정보 확인·수정',profileHide:'기본정보 접기',entryTitle:'입력 방법',entrySelf:'고객 본인·법정대리인이 입력',entryStaff:'고객 요청으로 직원이 대신 입력',assistance:'고객 또는 법정대리인에게 동의 내용을 안내하고 동의 선택을 확인했습니다.',saved:'작성 내용을 매장 PC에 보관했습니다',savedHelp:'직원이 확인한 뒤 고객 기록에 연결합니다.',languageUnsupported:'현재 매장 PC를 업데이트한 뒤 다국어 설문을 제출해 주세요. 작성 내용은 이 화면에 유지됩니다.'},
  en:{steps:['Details and care','Habits and discomfort','Review and submit'],identityTitle:'Basic customer details',identityHelp:'Name, date of birth and phone help staff identify this consultation. You may leave a field blank and tell staff later.',profileHelp:'Please review your basic details. Internal customer numbers are not displayed.',profileShow:'Review or edit basic details',profileHide:'Hide basic details',entryTitle:'Who entered the answers?',entrySelf:'Customer or legal guardian',entryStaff:'Staff entering at the customer’s request',assistance:'I explained the consent information to the customer or legal guardian and confirmed their consent choices.',saved:'Your answers are saved on the store PC',savedHelp:'Staff will review them and link them to the customer record.',languageUnsupported:'Please update the store PC before submitting this multilingual form. Your answers remain on this screen.'},
  ja:{steps:['基本情報・ケア選択','習慣・気になる部位','確認・送信'],identityTitle:'お客様の基本情報',identityHelp:'氏名・生年月日・電話番号で相談を区別します。入力が難しい項目は空欄にして、後でスタッフにお伝えください。',profileHelp:'最初に入力した基本情報を確認してください。内部のお客様番号は表示しません。',profileShow:'基本情報の確認・修正',profileHide:'基本情報を閉じる',entryTitle:'入力方法',entrySelf:'お客様本人・法定代理人が入力',entryStaff:'お客様の依頼でスタッフが入力',assistance:'お客様または法定代理人に同意内容を説明し、同意の選択を確認しました。',saved:'記入内容を店舗のPCに保管しました',savedHelp:'スタッフが確認してお客様の記録と関連付けます。',languageUnsupported:'多言語アンケートの送信前に店舗のPCを更新してください。回答はこの画面に保持されます。'},
};
const consentV2 = {
  ko:{...copy.ko.storeConsent,notice:'이 매장은 상담과 고객 확인을 위해 선택 입력한 이름·생년월일·전화번호·직업과 관리 습관을 수집·이용하고 매장 PC에 보관합니다. 본사로 전송하지 않습니다.',care:'개인정보의 수집·이용 및 상담 내용 보관에 동의합니다.',health:'불편 부위·피부 고민·관련 메모의 민감정보 수집·이용 및 보관에 별도로 동의합니다.',refusal:'동의를 거부할 수 있습니다. 기본 동의가 없으면 이 설문을 저장하지 않으며 직원과 직접 상담할 수 있습니다. 민감정보 동의가 없으면 해당 답변을 지우고 관리 습관만 제출할 수 있습니다.'},
  en:{...copy.en.storeConsent,notice:'This store collects and uses the optional name, date of birth, phone, occupation and care habits for consultation and customer identification. Answers are kept on the store PC and are not sent to headquarters.',care:'I agree to the collection and use of personal information and storage of consultation answers.',health:'I separately agree to the collection, use and storage of sensitive information about discomfort, skin concerns and related notes.',refusal:'You may refuse consent. Without the basic consent this form cannot be saved; you may speak to staff instead. Without sensitive-information consent, remove those answers and submit care habits only.'},
  ja:{...copy.ja.storeConsent,notice:'この店舗は相談とお客様の確認のため、任意の氏名・生年月日・電話番号・職業とケア習慣を収集・利用し、店舗のPCに保管します。本社には送りません。',care:'個人情報の収集・利用および相談内容の保管に同意します。',health:'気になる部位・肌の悩み・関連メモの機微情報の収集・利用・保管に別途同意します。',refusal:'同意を拒否できます。基本同意がない場合、このアンケートは保存せずスタッフに直接相談できます。機微情報に同意しない場合は該当回答を削除し、ケア習慣だけ送信できます。'},
};
const receiptPending={
  ko:'매장 PC의 저장 결과를 아직 확인하지 못했습니다. 작성한 답변은 그대로 있습니다. ‘같은 요청의 저장 결과 확인’을 눌러 주세요.',
  en:'The store PC has not confirmed the result yet. Your answers are still here. Select “Check the same submission again.”',
  ja:'店舗のPCの保存結果をまだ確認できません。記入した回答はそのままです。「同じ送信の結果を確認」を押してください。',
};
const currentCopy=Object.fromEntries(SELF_INTAKE_LANGUAGES.map(language=>[language,{...copy[language],...profileFirst[language],receiptPending:receiptPending[language],errors:{...copy[language].errors,ratings:{ko:'선택한 항목의 0~10 강도를 확인해 주세요.',en:'Check the 0–10 rating for the selected concern.',ja:'選択した項目の0～10の程度を確認してください。'}[language]}}]));
const onlineIdentity={
  ko:{required:'필수',identityHelp:'온라인 사전 설문은 고객 확인을 위해 이름·생년월일·전화번호를 모두 입력해 주세요.',profileSection:'기본정보 확인·제출',submit:'작성 내용 제출',errors:{identityRequired:'온라인 사전 설문에는 이름·생년월일·전화번호를 모두 입력해 주세요.',birthRequired:'정확한 생년월일을 입력해 주세요.',phoneRequired:'연락받을 수 있는 전화번호를 입력해 주세요.'}},
  en:{required:'Required',identityHelp:'For an online pre-visit form, enter your name, date of birth and phone so staff can identify you.',profileSection:'Basic details and submission',submit:'Submit answers',errors:{identityRequired:'Your name, date of birth and phone are all required for an online pre-visit form.',birthRequired:'Enter a valid date of birth.',phoneRequired:'Enter a phone number where staff can reach you.'}},
  ja:{required:'必須',identityHelp:'オンラインの事前アンケートでは、お客様の確認のため氏名・生年月日・電話番号をすべて入力してください。',profileSection:'基本情報の確認・送信',submit:'回答を送信',errors:{identityRequired:'オンラインの事前アンケートには氏名・生年月日・電話番号がすべて必要です。',birthRequired:'正しい生年月日を入力してください。',phoneRequired:'連絡可能な電話番号を入力してください。'}},
};
for(const language of SELF_INTAKE_LANGUAGES)Object.assign(currentCopy[language].errors,onlineIdentity[language].errors);
const relayCopy=Object.fromEntries(SELF_INTAKE_LANGUAGES.map(language=>[language,{...currentCopy[language],...onlineIdentity[language],errors:currentCopy[language].errors}]));
freeze(onlineIdentity);freeze(relayCopy);
freeze(copy); freeze(translations); freeze(currentCopy); freeze(consentV2);
const invalid = () => { throw Object.assign(new Error(copy.ko.errors.presentation), {code:'CUSTOMER_INTAKE_INVALID',reason:'presentation'}); };
export function selfIntakeCopy(language='ko',purpose='store') {
  if (!SELF_INTAKE_LANGUAGES.includes(language)) invalid();
  return purpose==='relay'?relayCopy[language]:currentCopy[language];
}
export function localizedSelfIntakeQuestions(category, language='ko') {
  selfIntakeCopy(language);
  return selfIntakeQuestions(category).map(question => {
    const words = language === 'ko' ? null : translations[language][category]?.[question.id];
    if (language !== 'ko' && (!words || question.options.some(option => !words[1][option.value]))) invalid();
    return {...question,label:words?.[0] ?? question.label,options:question.options.map(option => ({...option,label:words?.[1][option.value] ?? option.label}))};
  });
}
export function selfIntakeRatingScale(language='ko') {
  selfIntakeCopy(language);
  return {version:1,min:0,max:10,step:1,...{
    ko:{title:'느끼는 정도 (NRS)',zero:'0 · 없음',ten:'10 · 매우 심함',skip:'모르겠음·나중에 상담',help:'현재 본인이 느끼는 정도를 골라 주세요. 진단 점수가 아니며, 선택하지 않은 값은 0으로 기록하지 않습니다.'},
    en:{title:'How strong does it feel? (NRS)',zero:'0 · None',ten:'10 · Very severe',skip:'Unsure · discuss later',help:'Rate how it feels to you now. This is not a diagnosis. An unanswered rating is not recorded as zero.'},
    ja:{title:'感じる程度 (NRS)',zero:'0 · なし',ten:'10 · とても強い',skip:'わからない・後で相談',help:'今ご自身が感じる程度を選んでください。診断の点数ではありません。未回答を0として記録しません。'},
  }[language]};
}
export function selfIntakeRatingTargets(form,language='ko') {
  const targets=[];
  for(const question of localizedSelfIntakeQuestions(form.category,language)){
    if(question.id==='tightness'&&['sometimes','often'].includes(form.answers.tightness))targets.push({id:'tightness',questionId:question.id,label:question.label});
    if((form.category==='skin'&&question.id==='skin-concerns')||(form.category==='body'&&question.id==='concerns')){
      for(const option of question.options)if((form.answers[question.id]??[]).includes(option.value))targets.push({id:`${question.id}:${option.value}`,questionId:question.id,label:option.label});
    }
  }
  return targets;
}
export function selfIntakeConsent(language='ko', purpose='store', version=purpose==='relay'?4:2) {
  const words = selfIntakeCopy(language);
  if (!['store','preview','relay'].includes(purpose)) invalid();
  const relay={
    ko:{...consentV2.ko,notice:'이 매장은 상담과 고객 확인을 위해 선택 입력한 기본정보·관리 습관·동의한 불편 부위를 수집·이용합니다. 바디컨디셔너 사이트에는 고객 브라우저에서 암호화한 설문을 최대 7일 임시 보관하고, 지정 매장 PC가 받아 장기 보관합니다. 사이트에는 복호화키를 두지 않습니다.',retention:'암호화된 임시 설문은 접수 후 최대 7일 또는 PC 보관 확인 후 정리합니다. PC 원문은 관련 마지막 관리일과 이용권 종료일 중 늦은 날부터 3년 기준으로 관리하며 기준일이 없는 상담은 직원이 확인합니다. 삭제·동의 철회는 해당 매장에 요청할 수 있습니다.'},
    en:{...consentV2.en,notice:'This store collects optional details, care habits and separately consented concerns for consultation and identification. Your browser encrypts the form before the Body Conditioner site temporarily holds it for up to 7 days. The designated store PC receives it for long-term storage; the site does not hold the decryption key.',retention:'Temporary encrypted forms are removed within 7 days or after confirmed PC storage. The store PC follows the existing three-year guideline from the later of the relevant last care date or pass end date. Staff review forms without a reference date. Contact the store for deletion or consent withdrawal.'},
    ja:{...consentV2.ja,notice:'この店舗は相談とお客様の確認のため、任意の基本情報・ケア習慣・別途同意された気になる部位を収集・利用します。ブラウザーで暗号化した回答をバディコンディショナーのサイトに最長7日間一時保管し、指定店舗のPCが受信して長期保管します。サイトに復号鍵は保管しません。',retention:'一時的な暗号文は最長7日間、またはPCの保管確認後に削除します。PCの原文は関連する最終ケア日と利用券終了日の遅い方から3年間を基準に管理し、基準日未定の相談はスタッフが確認します。削除や同意の撤回は店舗にご相談ください。'},
  };
  if(version===3||version===4){
    relay.ko.retention='임시 접수의 수신·조회 유효기간은 7일입니다. PC 보관 확인 때 암호문을 정리하고, 만료된 사본은 요청 시 및 매일 정기 정리에서 삭제합니다. PC 원문은 관련 마지막 관리일과 이용권 종료일 중 늦은 날부터 3년 기준으로 관리하며 기준일이 없는 상담은 직원이 확인합니다. 삭제·동의 철회는 해당 매장에 요청할 수 있습니다.';
    relay.en.retention='Temporary receipt can be read or collected for 7 days. Ciphertext is cleared after confirmed PC storage; expired copies are deleted on requests and in daily maintenance. The PC follows the existing three-year guideline from the later of the relevant last care date or pass end date, with staff review where no reference date exists. Contact the store for deletion or withdrawal.';
    relay.ja.retention='一時受付の受信・照会有効期間は7日間です。PCの保管確認時に暗号文を削除し、期限切れのコピーはリクエスト時と毎日の定期整理で削除します。PC原文は関連する最終ケア日と利用券終了日の遅い方から3年間を基準に管理し、基準日未定の相談はスタッフが確認します。削除・同意撤回は店舗にご相談ください。';
  }
  if(version===4){
    relay.ko.notice='이 매장은 상담과 고객 확인을 위해 필수 입력한 이름·생년월일·전화번호와 선택 입력한 직업·관리 습관·별도 동의한 불편 부위를 수집·이용합니다. 바디컨디셔너 사이트에는 고객 브라우저에서 암호화한 설문을 최대 7일 임시 보관하고, 지정 매장 PC가 받아 장기 보관합니다. 사이트에는 복호화키를 두지 않습니다.';
    relay.en.notice='This store collects your required name, date of birth and phone, optional occupation and care habits, and separately consented concerns for consultation and identification. Your browser encrypts the form before the Body Conditioner site temporarily holds it for up to 7 days. The designated store PC receives it for long-term storage; the site does not hold the decryption key.';
    relay.ja.notice='この店舗は相談とお客様の確認のため、必須の氏名・生年月日・電話番号、任意の職業・ケア習慣、別途同意された気になる部位を収集・利用します。ブラウザーで暗号化した回答をバディコンディショナーのサイトに最長7日間一時保管し、指定店舗のPCが受信して長期保管します。サイトに復号鍵は保管しません。';
  }
  return {...(purpose === 'preview'?words.previewConsent:purpose==='relay'?relay[language]:version===1?words.storeConsent:consentV2[language]),title:words.consentTitle,retentionTitle:words.retentionTitle,signer:words.signer,self:words.self,guardian:words.guardian,guardianName:words.guardianName};
}
export function createSelfIntakePresentation(category, language='ko', purpose='store', version=purpose==='relay'?4:2, questionVersion=1) {
  if (!['skin','body'].includes(category)) invalid();
  if(![1,2,3,4].includes(version)||version>=3&&purpose!=='relay')invalid();
  if(![1,2].includes(questionVersion))invalid();
  return {schemaVersion:CUSTOMER_SELF_INTAKE_VERSION,questionVersion,consentVersion:`${purpose==='store'?'store-local':purpose==='relay'?'relay-seven-days':'synthetic-preview'}-v${version}`,language,category,purpose,
    questions:localizedSelfIntakeQuestions(category,language),consent:selfIntakeConsent(language,purpose,version),...(questionVersion===2?{ratingScale:selfIntakeRatingScale(language)}:{})};
}
function same(value, expected) {
  if (!expected || typeof expected !== 'object') return value === expected;
  return !!value && typeof value === 'object' && Array.isArray(value) === Array.isArray(expected)
    && Object.keys(value).length === Object.keys(expected).length && Object.keys(expected).every(key => Object.hasOwn(value,key) && same(value[key],expected[key]));
}
export function validateSelfIntakePresentation(value, {category,purpose}={}) {
  if (!value || value.category!==category || value.purpose!==purpose) invalid();
  const prefix=purpose==='store'?'store-local':purpose==='relay'?'relay-seven-days':'synthetic-preview';
  const version=value.consentVersion===`${prefix}-v1`?1:value.consentVersion===`${prefix}-v3`?3:value.consentVersion===`${prefix}-v4`?4:2;
  const expected=createSelfIntakePresentation(category,value.language,purpose,version,value.questionVersion);
  if (!same(value,expected)) invalid();
  return expected;
}
export function selfIntakeError(error, language='ko') {
  const words=selfIntakeCopy(language);
  return error?.code==='CUSTOMER_INTAKE_INVALID' ? words.errors[error.reason] ?? (language==='ko'&&error.message?error.message:words.errors.fields) : error?.message ?? words.preview.failed;
}
