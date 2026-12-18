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
        let trackId: String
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
        }

        func chapterCount(_ n: Int) -> String {
            n == 1 ? oneChapter : chapters.replacingOccurrences(of: "{n}", with: String(n))
        }
    }

    static let artistName = "Bíblia Narrada"
    static let catalogFileName = "car-catalog.json"
    static let audioDirName = "audios"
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
            let trackId: String?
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
                title: $0.title ?? "",
                trackId: $0.trackId ?? ""
            )
        }
        return CarPlayBibleCatalog(
            baseDir: baseDir,
            version: version,
            versionLabel: raw.versionLabel ?? version.uppercased(),
            narrator: raw.narrator,
            defaultNarrator: raw.defaultNarrator,
            ext: raw.ext ?? "mp3",
            cdnBase: normalizedCdn,
            lastPlayed: lp,
            books: books,
            labels: Labels(raw.labels ?? [:])
        )
    }

    static func defaultCatalog(baseDir: URL?) -> CarPlayBibleCatalog {
        CarPlayBibleCatalog(
            baseDir: baseDir,
            version: "otb",
            versionLabel: "Português - OTB",
            narrator: nil,
            defaultNarrator: nil,
            ext: "mp3",
            cdnBase: defaultCdnBase,
            lastPlayed: nil,
            books: defaultPortugueseBooks(),
            labels: Labels()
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
