import Foundation

/// Loads the Bible catalog synced by the Angular app (`Library/NoCloud/car-catalog.json`)
/// for CarPlay browsing and playback, falling back to the bundled 66-book Portuguese OTB
/// catalog when the app has not synced yet.
struct CarPlayBibleCatalog: Sendable {
    struct Book: Sendable {
        let index: Int
        let iso: String
        let abbrev: String
        let name: String
        let chapters: Int
        let isOldTestament: Bool
    }

    struct LastPlayed: Sendable {
        let bookIdx: Int
        let chapter: Int
        let title: String
        /// The reading plan it was heard from, and the day; nil when it was the book.
        var planId: String?
        var day: Int?
        var positionMs = 0
        /// ms since epoch; 0 when unknown.
        var at = 0
    }

    /// Chapters ready to play, from `start` on, `seconds` into it.
    struct Queue: Sendable {
        let items: [QueueItem]
        let start: Int
        var seconds: Double = 0
    }

    struct Portion: Sendable {
        let bookIdx: Int
        let chapter: Int
        let heard: Bool
    }

    struct PlanDay: Sendable {
        let day: Int
        let portions: [Portion]

        var isHeard: Bool { portions.allSatisfy { $0.heard } }
    }

    struct ReadingPlan: Sendable {
        let id: String
        let title: String
        let started: Bool
        let days: [PlanDay]

        /// Where the listener is: the first day with something left to hear; nil when all was heard.
        var currentDay: PlanDay? { days.first { !$0.isHeard } }
    }

    /// The plan and day a queued chapter belongs to.
    struct PlanRef: Sendable {
        let planId: String
        let title: String
        let day: Int
        let portion: Int
    }

    struct QueueItem: Sendable {
        let book: Book
        let chapter: Int
        let plan: PlanRef?
    }

    /// The car screen's own texts, in the language of the Bible in use (src/app/data/car-labels.ts).
    struct Labels: Sendable {
        let resume: String
        let resumeHint: String
        let home: String
        let quickAccess: String
        let downloaded: String
        let downloadedOne: String
        let oldTestament: String
        let newTestament: String
        let oldShort: String
        let newShort: String
        let oneChapter: String
        let chapters: String
        let plans: String
        let day: String
        let dayOf: String
        let days: String

        /// `raw` is the catalog's `labels`; whatever it lacks stays in Portuguese.
        init(_ raw: [String: String] = [:]) {
            resume = raw["resume"] ?? "Continuar"
            resumeHint = raw["resumeHint"] ?? "Continuar ouvindo"
            home = raw["home"] ?? "Início"
            quickAccess = raw["quickAccess"] ?? "Acesso rápido"
            downloaded = raw["downloaded"] ?? "Baixados"
            downloadedOne = raw["downloadedOne"] ?? "Baixado"
            oldTestament = raw["oldTestament"] ?? "Antigo Testamento"
            newTestament = raw["newTestament"] ?? "Novo Testamento"
            oldShort = raw["oldShort"] ?? "Antigo"
            newShort = raw["newShort"] ?? "Novo"
            oneChapter = raw["oneChapter"] ?? "1 capítulo"
            chapters = raw["chapters"] ?? "{n} capítulos"
            plans = raw["plans"] ?? "Planos"
            day = raw["day"] ?? "Dia {n}"
            dayOf = raw["dayOf"] ?? "Dia {n} de {t}"
            days = raw["days"] ?? "{n} dias"
        }

        func dayName(_ n: Int) -> String {
            day.replacingOccurrences(of: "{n}", with: String(n))
        }

        func dayOfTotal(_ n: Int, _ total: Int) -> String {
            dayOf.replacingOccurrences(of: "{n}", with: String(n))
                .replacingOccurrences(of: "{t}", with: String(total))
        }

        func dayCount(_ n: Int) -> String {
            days.replacingOccurrences(of: "{n}", with: String(n))
        }

        func chapterCount(_ n: Int) -> String {
            n == 1 ? oneChapter : chapters.replacingOccurrences(of: "{n}", with: String(n))
        }
    }

    static let artistName = "Bíblia Narrada"
    static let catalogFileName = "car-catalog.json"
    static let audioDirName = "audios"
    /// The last chapter heard, by who wrote it: this side, in the car, and the app (src/app/utils/car-last.ts).
    static let lastFileName = "car-last.json"
    static let lastAppFileName = "car-last-app.json"
    /// Plan chapters heard in the car, one file each, until the app marks them in the plan.
    static let heardDirName = "car-heard"
    /// Days queued after the chosen one (PLAN_QUEUE_DAYS in car-catalog-sync.service.ts).
    static let planQueueDays = 7
    static let defaultCdnBase = "https://pub-7db5ca77d7e14ca79a36013b9fc40870.r2.dev/audios/pt/OTB/"

    let baseDir: URL?
    let version: String
    let versionLabel: String
    let narrator: String?
    let defaultNarrator: String?
    let ext: String
    let cdnBase: String
    let lastPlayed: LastPlayed?
    let books: [Book]
    let labels: Labels
    let plans: [ReadingPlan]

    var oldTestamentBooks: [Book] { books.filter { $0.isOldTestament } }
    var newTestamentBooks: [Book] { books.filter { !$0.isOldTestament } }
    var psalmsBook: Book? { books.first { $0.index == 18 } }

    func book(at index: Int) -> Book? {
        books.first { $0.index == index }
    }

    static func load() -> CarPlayBibleCatalog {
        let baseDir = noCloudDirectory()
        if let dir = baseDir {
            let fileURL = dir.appendingPathComponent(catalogFileName)
            if let data = try? Data(contentsOf: fileURL),
               let parsed = parse(jsonData: data, baseDir: dir),
               !parsed.books.isEmpty {
                return parsed
            }
        }
        return defaultCatalog(baseDir: baseDir)
    }

    static func noCloudDirectory() -> URL? {
        guard let lib = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else {
            return nil
        }
        return lib.appendingPathComponent("NoCloud", isDirectory: true)
    }

    static func parse(jsonData: Data, baseDir: URL?) -> CarPlayBibleCatalog? {
        struct RawLastPlayed: Decodable {
            let bookIdx: Int
            let chapter: Int
            let title: String?
        }
        struct RawBook: Decodable {
            let index: Int
            let iso: String
            let abbrev: String
            let name: String
            let chapters: Int
            let testament: String?
        }
        struct RawCatalog: Decodable {
            let version: String?
            let versionLabel: String?
            let narrator: String?
            let defaultNarrator: String?
            let ext: String?
            let cdnBase: String?
            let lastPlayed: RawLastPlayed?
            let books: [RawBook]?
            let labels: [String: String]?
            let plans: [RawPlan]?
        }
        struct RawPlanDay: Decodable {
            let day: Int
            let portions: [[Int]]
        }
        struct RawPlan: Decodable {
            let id: String
            let title: String
            let started: Bool
            let days: [RawPlanDay]
        }

        guard let raw = try? JSONDecoder().decode(RawCatalog.self, from: jsonData),
              let rawBooks = raw.books, !rawBooks.isEmpty else {
            return nil
        }

        let version = raw.version ?? "otb"
        let cdn = raw.cdnBase ?? defaultCdnBase
        let normalizedCdn = cdn.hasSuffix("/") ? cdn : cdn + "/"
        let books = rawBooks.compactMap { b -> Book? in
            guard b.chapters > 0, !b.iso.isEmpty else { return nil }
            let isOT = (b.testament?.uppercased() ?? (b.index < 39 ? "OT" : "NT")) == "OT"
            return Book(index: b.index, iso: b.iso, abbrev: b.abbrev, name: b.name, chapters: b.chapters, isOldTestament: isOT)
        }
        let lp: LastPlayed? = raw.lastPlayed.map {
            LastPlayed(
                bookIdx: $0.bookIdx,
                chapter: $0.chapter,
                title: $0.title ?? ""
            )
        }
        let heard = readHeard(baseDir: baseDir)
        let plans = (raw.plans ?? []).compactMap { rawPlan -> ReadingPlan? in
            var started = rawPlan.started
            let days = rawPlan.days.compactMap { rawDay -> PlanDay? in
                let portions = rawDay.portions.filter { $0.count >= 2 }.map { values -> Portion in
                    let inCar = heard.contains(
                        heardKey(planId: rawPlan.id, day: rawDay.day, bookIdx: values[0], chapter: values[1])
                    )
                    if inCar { started = true }
                    let marked = values.count > 2 && values[2] == 1
                    return Portion(bookIdx: values[0], chapter: values[1], heard: inCar || marked)
                }
                return portions.isEmpty ? nil : PlanDay(day: rawDay.day, portions: portions)
            }
            guard !days.isEmpty else { return nil }
            return ReadingPlan(id: rawPlan.id, title: rawPlan.title, started: started, days: days)
        }
        return CarPlayBibleCatalog(
            baseDir: baseDir,
            version: version,
            versionLabel: raw.versionLabel ?? version.uppercased(),
            narrator: raw.narrator,
            defaultNarrator: raw.defaultNarrator,
            ext: raw.ext ?? "mp3",
            cdnBase: normalizedCdn,
            lastPlayed: latestHeard(baseDir: baseDir, synced: lp, books: books),
            books: books,
            labels: Labels(raw.labels ?? [:]),
            plans: plans
        )
    }

    /// What car-last.json and car-last-app.json hold.
    private struct LastFile: Codable {
        let bookIdx: Int
        let chapter: Int
        let planId: String?
        let day: Int?
        let positionMs: Int
        let at: Int
    }

    /// The latest of the last chapters heard, in the car or in the app, that the voice in use has.
    private static func latestHeard(baseDir: URL?, synced: LastPlayed?, books: [Book]) -> LastPlayed? {
        guard let baseDir else { return synced }
        var latest = synced
        for name in [lastAppFileName, lastFileName] {
            // Being written by the app: the other ones do.
            guard let data = try? Data(contentsOf: baseDir.appendingPathComponent(name)),
                  let last = try? JSONDecoder().decode(LastFile.self, from: data),
                  last.at >= (latest?.at ?? 0),
                  let book = books.first(where: { $0.index == last.bookIdx }),
                  last.chapter >= 1, last.chapter <= book.chapters else { continue }
            latest = LastPlayed(
                bookIdx: last.bookIdx, chapter: last.chapter, title: "",
                planId: last.planId, day: last.day, positionMs: max(0, last.positionMs), at: last.at
            )
        }
        return latest
    }

    /// Remembers the last chapter heard in the car, for "Continue" and the play button.
    func writeLast(_ item: QueueItem, seconds: Double) {
        guard let baseDir else { return }
        let last = LastFile(
            bookIdx: item.book.index, chapter: item.chapter, planId: item.plan?.planId, day: item.plan?.day,
            positionMs: seconds.isFinite ? Int(max(0, seconds) * 1000) : 0,
            at: Int(Date().timeIntervalSince1970 * 1000)
        )
        guard let data = try? JSONEncoder().encode(last) else { return }
        try? data.write(to: baseDir.appendingPathComponent(Self.lastFileName), options: .atomic)
    }

    /// Goes on from the last chapter heard, at the same point: in its plan, when it came from
    /// one, so that it counts there; otherwise in its book. Nil when nothing was heard yet.
    func resumeQueue() -> Queue? {
        guard let last = lastPlayed else { return nil }
        let seconds = Double(last.positionMs) / 1000
        if let plan = plans.first(where: { $0.id == last.planId }),
           let day = plan.days.first(where: { $0.day == last.day }),
           let portion = day.portions.firstIndex(where: { $0.bookIdx == last.bookIdx && $0.chapter == last.chapter }) {
            // Heard to the end (here, on the phone or on another device): on to what is left.
            let queue: Queue
            if day.portions[portion].heard, let current = plan.currentDay {
                queue = self.queue(for: plan, day: current)
            } else {
                queue = self.queue(for: plan, day: day, portion: portion, seconds: seconds)
            }
            if !queue.items.isEmpty { return queue }
        }
        guard let book = book(at: last.bookIdx), last.chapter >= 1, last.chapter <= book.chapters else { return nil }
        let whole = queue(for: book, chapter: last.chapter)
        return Queue(items: whole.items, start: whole.start, seconds: seconds)
    }

    /// Where to go when a chapter can't be played: with no connection, the next one that is
    /// downloaded; otherwise simply the next one. Nil when there is none.
    func nextPlayable(after index: Int, in items: [QueueItem], offline: Bool) -> Int? {
        items.indices.first {
            $0 > index && (!offline || localAudioURL(for: items[$0].book, chapter: items[$0].chapter) != nil)
        }
    }

    private struct HeardChapter: Codable {
        let planId: String
        let day: Int
        let bookIdx: Int
        let chapter: Int
        let at: Int
    }

    private static func heardKey(planId: String, day: Int, bookIdx: Int, chapter: Int) -> String {
        "\(day):\(bookIdx):\(chapter):\(planId)"
    }

    /// What was heard in the car and the app has not marked in the plans yet.
    private static func readHeard(baseDir: URL?) -> Set<String> {
        guard let dir = baseDir?.appendingPathComponent(heardDirName, isDirectory: true),
              let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else {
            return []
        }
        var keys = Set<String>()
        for name in names where name.hasSuffix(".json") {
            guard let data = try? Data(contentsOf: dir.appendingPathComponent(name)),
                  let entry = try? JSONDecoder().decode(HeardChapter.self, from: data) else { continue }
            keys.insert(heardKey(planId: entry.planId, day: entry.day, bookIdx: entry.bookIdx, chapter: entry.chapter))
        }
        return keys
    }

    /// Keeps, for the app to mark in the plan, a plan chapter that played to its end
    /// (`collectHeard` in car-catalog-sync.service.ts). The app may be closed.
    func writeHeard(_ item: QueueItem) {
        guard let plan = item.plan,
              let dir = baseDir?.appendingPathComponent(Self.heardDirName, isDirectory: true) else { return }
        let at = Int(Date().timeIntervalSince1970 * 1000)
        let entry = HeardChapter(
            planId: plan.planId, day: plan.day, bookIdx: item.book.index, chapter: item.chapter, at: at
        )
        guard let data = try? JSONEncoder().encode(entry) else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: dir.appendingPathComponent("\(at)-\(plan.day)-\(plan.portion).json"), options: .atomic)
    }

    /// The whole book, starting at the chosen chapter.
    func queue(for book: Book, chapter: Int) -> Queue {
        let items = (1...max(1, book.chapters)).map { QueueItem(book: book, chapter: $0, plan: nil) }
        return Queue(items: items, start: min(max(0, chapter - 1), items.count - 1))
    }

    /// The plan from a day on, starting at the day's first chapter not heard yet (at its
    /// first one when all were), as the Plans page does; from the same point, if it was the last
    /// one heard. Empty when nothing can be played.
    func queue(for plan: ReadingPlan, day: PlanDay) -> Queue {
        guard let pending = day.portions.firstIndex(where: { !$0.heard }) else {
            return queue(for: plan, day: day, portion: 0, seconds: 0)
        }
        let next = day.portions[pending]
        let wasHere = lastPlayed.map {
            $0.planId == plan.id && $0.day == day.day && $0.bookIdx == next.bookIdx && $0.chapter == next.chapter
        } ?? false
        let seconds = wasHere ? Double(lastPlayed?.positionMs ?? 0) / 1000 : 0
        return queue(for: plan, day: day, portion: pending, seconds: seconds)
    }

    /// The plan from one of the chapters of a day on.
    private func queue(for plan: ReadingPlan, day: PlanDay, portion startPortion: Int, seconds: Double) -> Queue {
        guard let from = plan.days.firstIndex(where: { $0.day == day.day }) else { return Queue(items: [], start: 0) }
        var items: [QueueItem] = []
        var start = 0
        for (offset, planDay) in plan.days[from...].prefix(1 + Self.planQueueDays).enumerated() {
            for (index, portion) in planDay.portions.enumerated() {
                // Not narrated yet by the voice in use.
                guard let book = book(at: portion.bookIdx),
                      portion.chapter >= 1, portion.chapter <= book.chapters else { continue }
                if offset == 0 && index < startPortion { start += 1 }
                let ref = PlanRef(planId: plan.id, title: plan.title, day: planDay.day, portion: index)
                items.append(QueueItem(book: book, chapter: portion.chapter, plan: ref))
            }
        }
        return Queue(items: items, start: max(0, min(start, items.count - 1)), seconds: seconds)
    }

    /// "Gênesis 1, Salmos 23"
    func chapterNames(of day: PlanDay) -> String {
        day.portions.compactMap { portion in
            book(at: portion.bookIdx).map { "\($0.name) \(portion.chapter)" }
        }.joined(separator: ", ")
    }

    static func defaultCatalog(baseDir: URL?) -> CarPlayBibleCatalog {
        let books = defaultPortugueseBooks()
        return CarPlayBibleCatalog(
            baseDir: baseDir,
            version: "otb",
            versionLabel: "Português - OTB",
            narrator: nil,
            defaultNarrator: nil,
            ext: "mp3",
            cdnBase: defaultCdnBase,
            lastPlayed: latestHeard(baseDir: baseDir, synced: nil, books: books),
            books: books,
            labels: Labels(),
            plans: []
        )
    }

    /// Resolves offline downloaded file first, falling back to the R2 CDN URL.
    func audioURL(for book: Book, chapter: Int) -> URL? {
        if let local = localAudioURL(for: book, chapter: chapter) {
            return local
        }
        let iso = book.iso.uppercased()
        let urlString = "\(cdnBase)\(iso)/\(iso)%20\(chapter).\(ext)"
        return URL(string: urlString)
    }

    func localAudioURL(for book: Book, chapter: Int) -> URL? {
        guard let dir = baseDir?.appendingPathComponent(Self.audioDirName, isDirectory: true) else {
            return nil
        }
        let primaryId = Self.buildTrackId(version: version, abbrev: book.abbrev, chapter: chapter, narrator: narrator)
        if let found = findWithSupportedExt(in: dir, id: primaryId) {
            return found
        }
        if let narrator, narrator == defaultNarrator {
            let legacyId = Self.buildTrackId(version: version, abbrev: book.abbrev, chapter: chapter, narrator: nil)
            return findWithSupportedExt(in: dir, id: legacyId)
        }
        return nil
    }

    func downloadedBooks() -> [Book] {
        guard let dir = baseDir?.appendingPathComponent(Self.audioDirName, isDirectory: true),
              let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path),
              !names.isEmpty else {
            return []
        }
        return books.filter { book in
            if localAudioURL(for: book, chapter: 1) != nil { return true }
            let sample = Self.idToFileName(
                Self.buildTrackId(version: version, abbrev: book.abbrev, chapter: 0, narrator: narrator),
                ext: ext
            )
            guard let range = sample.range(of: "-0.") else { return false }
            let prefix = String(sample[..<range.lowerBound]) + "-"
            return names.contains { $0.hasPrefix(prefix) }
        }
    }

    private func findWithSupportedExt(in dir: URL, id: String) -> URL? {
        let fm = FileManager.default
        let primary = dir.appendingPathComponent(Self.idToFileName(id, ext: ext))
        if fm.fileExists(atPath: primary.path) { return primary }
        let altExt = ext == "m4a" ? "mp3" : "m4a"
        let alt = dir.appendingPathComponent(Self.idToFileName(id, ext: altExt))
        if fm.fileExists(atPath: alt.path) { return alt }
        return nil
    }

    static func buildTrackId(version: String, abbrev: String, chapter: Int, narrator: String?) -> String {
        if let narrator, !narrator.isEmpty {
            return "\(version)-\(narrator)-\(abbrev)-\(chapter)"
        }
        return "\(version)-\(abbrev)-\(chapter)"
    }

    /// Mirrors `idToFileName` in `src/app/storage/audio-storage.ts`.
    static func idToFileName(_ id: String, ext: String) -> String {
        var out = ""
        out.reserveCapacity(id.count + ext.count + 1)
        for scalar in id.unicodeScalars {
            let v = scalar.value
            let isSafe = (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A)
                || (v >= 0x30 && v <= 0x39) || v == 0x2D
            if isSafe {
                out.unicodeScalars.append(scalar)
            } else {
                out += "_u\(String(v, radix: 16))_"
            }
        }
        return "\(out).\(ext)"
    }

    private static func defaultPortugueseBooks() -> [Book] {
        let raw: [(String, String, String, Int)] = [
            ("GEN", "Gn", "Gênesis", 50), ("EXO", "Êx", "Êxodo", 40), ("LEV", "Lv", "Levítico", 27),
            ("NUM", "Nm", "Números", 36), ("DEU", "Dt", "Deuteronômio", 34), ("JOS", "Js", "Josué", 24),
            ("JDG", "Jz", "Juízes", 21), ("RUT", "Rt", "Rute", 4), ("1SA", "1Sm", "1 Samuel", 31),
            ("2SA", "2Sm", "2 Samuel", 24), ("1KI", "1Rs", "1 Reis", 22), ("2KI", "2Rs", "2 Reis", 25),
            ("1CH", "1Cr", "1 Crônicas", 29), ("2CH", "2Cr", "2 Crônicas", 36), ("EZR", "Ed", "Esdras", 10),
            ("NEH", "Ne", "Neemias", 13), ("EST", "Et", "Ester", 10), ("JOB", "Jó", "Jó", 42),
            ("PSA", "Sl", "Salmos", 150), ("PRO", "Pv", "Provérbios", 31), ("ECC", "Ec", "Eclesiastes", 12),
            ("SNG", "Ct", "Cânticos", 8), ("ISA", "Is", "Isaías", 66), ("JER", "Jr", "Jeremias", 52),
            ("LAM", "Lm", "Lamentações", 5), ("EZK", "Ez", "Ezequiel", 48), ("DAN", "Dn", "Daniel", 12),
            ("HOS", "Os", "Oséias", 14), ("JOL", "Jl", "Joel", 3), ("AMO", "Am", "Amós", 9),
            ("OBA", "Ob", "Obadias", 1), ("JON", "Jn", "Jonas", 4), ("MIC", "Mq", "Miquéias", 7),
            ("NAM", "Na", "Naum", 3), ("HAB", "Hc", "Habacuque", 3), ("ZEP", "Sf", "Sofonias", 3),
            ("HAG", "Ag", "Ageu", 2), ("ZEC", "Zc", "Zacarias", 14), ("MAL", "Ml", "Malaquias", 4),
            ("MAT", "Mt", "Mateus", 28), ("MRK", "Mc", "Marcos", 16), ("LUK", "Lc", "Lucas", 24),
            ("JHN", "Jo", "João", 21), ("ACT", "At", "Atos", 28), ("ROM", "Rm", "Romanos", 16),
            ("1CO", "1Co", "1 Coríntios", 16), ("2CO", "2Co", "2 Coríntios", 13), ("GAL", "Gl", "Gálatas", 6),
            ("EPH", "Ef", "Efésios", 6), ("PHP", "Fp", "Filipenses", 4), ("COL", "Cl", "Colossenses", 4),
            ("1TH", "1Ts", "1 Tessalonicenses", 5), ("2TH", "2Ts", "2 Tessalonicenses", 3),
            ("1TI", "1Tm", "1 Timóteo", 6), ("2TI", "2Tm", "2 Timóteo", 4), ("TIT", "Tt", "Tito", 3),
            ("PHM", "Fm", "Filemom", 1), ("HEB", "Hb", "Hebreus", 13), ("JAS", "Tg", "Tiago", 5),
            ("1PE", "1Pe", "1 Pedro", 5), ("2PE", "2Pe", "2 Pedro", 3), ("1JN", "1Jo", "1 João", 5),
            ("2JN", "2Jo", "2 João", 1), ("3JN", "3Jo", "3 João", 1), ("JUD", "Jd", "Judas", 1),
            ("REV", "Ap", "Apocalipse", 22)
        ]
        return raw.enumerated().map { idx, entry in
            Book(index: idx, iso: entry.0, abbrev: entry.1, name: entry.2, chapters: entry.3, isOldTestament: idx < 39)
        }
    }
}
