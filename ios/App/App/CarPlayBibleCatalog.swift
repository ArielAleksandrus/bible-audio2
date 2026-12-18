import Foundation

/// Loads the Bible catalog synced by the Angular app (`Library/NoCloud/car-catalog.json`)
/// for CarPlay browsing and playback, falling back to the bundled 66-book Portuguese ARA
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

    static let artistName = "Bíblia Narrada"
    static let catalogFileName = "car-catalog.json"
    static let audioDirName = "audios"
    static let defaultCdnBase = "https://pub-7db5ca77d7e14ca79a36013b9fc40870.r2.dev/audios/pt/ARA/"

    let baseDir: URL?
    let version: String
    let versionLabel: String
    let narrator: String?
    let defaultNarrator: String?
    let ext: String
    let cdnBase: String
    let lastPlayed: LastPlayed?
    let books: [Book]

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
        }

        guard let raw = try? JSONDecoder().decode(RawCatalog.self, from: jsonData),
              let rawBooks = raw.books, !rawBooks.isEmpty else {
            return nil
        }

        let version = raw.version ?? "ara"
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
            books: books
        )
    }

    static func defaultCatalog(baseDir: URL?) -> CarPlayBibleCatalog {
        CarPlayBibleCatalog(
            baseDir: baseDir,
            version: "ara",
            versionLabel: "Almeida Revista e Atualizada",
            narrator: nil,
            defaultNarrator: nil,
            ext: "mp3",
            cdnBase: defaultCdnBase,
            lastPlayed: nil,
            books: defaultPortugueseBooks()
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
            ("GEN", "gn", "Gênesis", 50), ("EXO", "ex", "Êxodo", 40), ("LEV", "lv", "Levítico", 27),
            ("NUM", "nm", "Números", 36), ("DEU", "dt", "Deuteronômio", 34), ("JOS", "js", "Josué", 24),
            ("JDG", "jz", "Juízes", 21), ("RUT", "rt", "Rute", 4), ("1SA", "1sm", "1 Samuel", 31),
            ("2SA", "2sm", "2 Samuel", 24), ("1KI", "1rs", "1 Reis", 22), ("2KI", "2rs", "2 Reis", 25),
            ("1CH", "1cr", "1 Crônicas", 29), ("2CH", "2cr", "2 Crônicas", 36), ("EZR", "ed", "Esdras", 10),
            ("NEH", "ne", "Neemias", 13), ("EST", "et", "Ester", 10), ("JOB", "jó", "Jó", 42),
            ("PSA", "sl", "Salmos", 150), ("PRO", "pv", "Provérbios", 31), ("ECC", "ec", "Eclesiastes", 12),
            ("SNG", "ct", "Cantares", 8), ("ISA", "is", "Isaías", 66), ("JER", "jr", "Jeremias", 52),
            ("LAM", "lm", "Lamentações", 5), ("EZK", "ez", "Ezequiel", 48), ("DAN", "dn", "Daniel", 12),
            ("HOS", "os", "Oséias", 14), ("JOL", "jl", "Joel", 3), ("AMO", "am", "Amós", 9),
            ("OBA", "ob", "Obadias", 1), ("JON", "jn", "Jonas", 4), ("MIC", "mq", "Miquéias", 7),
            ("NAM", "na", "Naum", 3), ("HAB", "hc", "Habacuque", 3), ("ZEP", "sf", "Sofonias", 3),
            ("HAG", "ag", "Ageu", 2), ("ZEC", "zc", "Zacarias", 14), ("MAL", "ml", "Malaquias", 4),
            ("MAT", "mt", "Mateus", 28), ("MRK", "mc", "Marcos", 16), ("LUK", "lc", "Lucas", 24),
            ("JHN", "jo", "João", 21), ("ACT", "at", "Atos", 28), ("ROM", "rm", "Romanos", 16),
            ("1CO", "1co", "1 Coríntios", 16), ("2CO", "2co", "2 Coríntios", 13), ("GAL", "gl", "Gálatas", 6),
            ("EPH", "ef", "Efésios", 6), ("PHP", "fp", "Filipenses", 4), ("COL", "cl", "Colossenses", 4),
            ("1TH", "1ts", "1 Tessalonicenses", 5), ("2TH", "2ts", "2 Tessalonicenses", 3),
            ("1TI", "1tm", "1 Timóteo", 6), ("2TI", "2tm", "2 Timóteo", 4), ("TIT", "tt", "Tito", 3),
            ("PHM", "fm", "Filemom", 1), ("HEB", "hb", "Hebreus", 13), ("JAS", "tg", "Tiago", 5),
            ("1PE", "1pe", "1 Pedro", 5), ("2PE", "2pe", "2 Pedro", 3), ("1JN", "1jo", "1 João", 5),
            ("2JN", "2jo", "2 João", 1), ("3JN", "3jo", "3 João", 1), ("JUD", "jd", "Judas", 1),
            ("REV", "ap", "Apocalipse", 22)
        ]
        return raw.enumerated().map { idx, entry in
            Book(index: idx, iso: entry.0, abbrev: entry.1, name: entry.2, chapters: entry.3, isOldTestament: idx < 39)
        }
    }
}
