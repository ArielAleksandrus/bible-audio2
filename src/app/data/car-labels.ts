/**
 * Texts of the Android Auto and CarPlay screens. They travel inside
 * car-catalog.json because the car can open with the app closed, when the
 * native side has no access to the i18n files. One entry per UI_LANGUAGES;
 * {n} is a number. Read by BibleCarCatalog.java and CarPlayBibleCatalog.swift,
 * which fall back to the Portuguese ones.
 */
export interface CarLabels {
  resume: string;
  resumeHint: string;
  home: string;
  quickAccess: string;
  downloaded: string;
  downloadedOne: string;
  offline: string;
  oldTestament: string;
  newTestament: string;
  /** Tab titles, where the full name doesn't fit. */
  oldShort: string;
  newShort: string;
  oneChapter: string;
  chapters: string;
  books: string;
  /** First tab: the reading plans. {t} is the plan's number of days. */
  plans: string;
  day: string;
  dayOf: string;
  days: string;
}

const PT: CarLabels = {
  resume: 'Continuar', resumeHint: 'Continuar ouvindo', home: 'Início', quickAccess: 'Acesso rápido',
  downloaded: 'Baixados', downloadedOne: 'Baixado', offline: 'Disponíveis sem internet',
  oldTestament: 'Antigo Testamento', newTestament: 'Novo Testamento', oldShort: 'Antigo', newShort: 'Novo',
  oneChapter: '1 capítulo', chapters: '{n} capítulos', books: '{n} livros',
  plans: 'Planos', day: 'Dia {n}', dayOf: 'Dia {n} de {t}', days: '{n} dias',
};

const CAR_LABELS: Readonly<Record<string, CarLabels>> = {
  pt: PT,
  en: {
    resume: 'Continue', resumeHint: 'Continue listening', home: 'Home', quickAccess: 'Quick access',
    downloaded: 'Downloaded', downloadedOne: 'Downloaded', offline: 'Available offline',
    oldTestament: 'Old Testament', newTestament: 'New Testament', oldShort: 'Old', newShort: 'New',
    oneChapter: '1 chapter', chapters: '{n} chapters', books: '{n} books',
    plans: 'Plans', day: 'Day {n}', dayOf: 'Day {n} of {t}', days: '{n} days',
  },
  es: {
    resume: 'Continuar', resumeHint: 'Seguir escuchando', home: 'Inicio', quickAccess: 'Acceso rápido',
    downloaded: 'Descargados', downloadedOne: 'Descargado', offline: 'Disponibles sin conexión',
    oldTestament: 'Antiguo Testamento', newTestament: 'Nuevo Testamento', oldShort: 'Antiguo', newShort: 'Nuevo',
    oneChapter: '1 capítulo', chapters: '{n} capítulos', books: '{n} libros',
    plans: 'Planes', day: 'Día {n}', dayOf: 'Día {n} de {t}', days: '{n} días',
  },
  zh: {
    resume: '继续', resumeHint: '继续收听', home: '首页', quickAccess: '快速访问',
    downloaded: '已下载', downloadedOne: '已下载', offline: '可离线收听',
    oldTestament: '旧约', newTestament: '新约', oldShort: '旧约', newShort: '新约',
    oneChapter: '1章', chapters: '{n}章', books: '{n}卷',
    plans: '计划', day: '第{n}天', dayOf: '第{n}天，共{t}天', days: '{n}天',
  },
  ja: {
    resume: '続きから', resumeHint: '続きを聴く', home: 'ホーム', quickAccess: 'クイックアクセス',
    downloaded: 'ダウンロード済み', downloadedOne: 'ダウンロード済み', offline: 'オフラインで再生可能',
    oldTestament: '旧約聖書', newTestament: '新約聖書', oldShort: '旧約', newShort: '新約',
    oneChapter: '1章', chapters: '{n}章', books: '{n}巻',
    plans: 'プラン', day: '{n}日目', dayOf: '{t}日中{n}日目', days: '{n}日間',
  },
};

export function carLabels(lang: string): CarLabels {
  return CAR_LABELS[lang] ?? PT;
}
