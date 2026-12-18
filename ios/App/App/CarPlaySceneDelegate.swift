import CarPlay
import UIKit

/// CarPlay Audio entry point (`CPTemplateApplicationSceneDelegate`).
///
/// Presents a `CPTabBarTemplate` with quick access (Continuar, Baixados, Salmos),
/// Antigo Testamento, and Novo Testamento. Selecting a chapter starts playback
/// through `CarPlayPlaybackManager` and opens `CPNowPlayingTemplate.shared`.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var interfaceController: CPInterfaceController?

    nonisolated func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        Task { @MainActor in
            self.interfaceController = interfaceController
            let root = self.buildRootTabBar()
            try? await interfaceController.setRootTemplate(root, animated: false)
        }
    }

    nonisolated func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnectInterfaceController interfaceController: CPInterfaceController
    ) {
        Task { @MainActor in
            self.interfaceController = nil
        }
    }

    private func buildRootTabBar() -> CPTabBarTemplate {
        let catalog = CarPlayBibleCatalog.load()

        let homeTab = buildHomeTemplate(catalog: catalog)
        homeTab.tabTitle = "Início"
        homeTab.tabImage = UIImage(systemName: "book.fill")

        let otTab = buildBookListTemplate(
            title: "Antigo Testamento",
            books: catalog.oldTestamentBooks,
            catalog: catalog
        )
        otTab.tabTitle = "Antigo"
        otTab.tabImage = UIImage(systemName: "scroll.fill")

        let ntTab = buildBookListTemplate(
            title: "Novo Testamento",
            books: catalog.newTestamentBooks,
            catalog: catalog
        )
        ntTab.tabTitle = "Novo"
        ntTab.tabImage = UIImage(systemName: "books.vertical.fill")

        return CPTabBarTemplate(templates: [homeTab, otTab, ntTab])
    }

    private func buildHomeTemplate(catalog: CarPlayBibleCatalog) -> CPListTemplate {
        var sections: [CPListSection] = []

        if let last = catalog.lastPlayed,
           let book = catalog.book(at: last.bookIdx),
           last.chapter >= 1, last.chapter <= book.chapters {
            let label = last.title.isEmpty ? "\(book.name) \(last.chapter)" : last.title
            let item = CPListItem(text: label, detailText: "Continuar ouvindo")
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.startPlayback(book: book, chapter: last.chapter, catalog: catalog)
                    completion()
                }
            }
            sections.append(CPListSection(items: [item], header: "Continuar", sectionIndexTitle: nil))
        }

        if let psalms = catalog.psalmsBook {
            let psalmsItem = CPListItem(text: psalms.name, detailText: "\(psalms.chapters) capítulos")
            psalmsItem.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.pushChapters(for: psalms, catalog: catalog)
                    completion()
                }
            }
            sections.append(CPListSection(items: [psalmsItem], header: "Acesso rápido", sectionIndexTitle: nil))
        }

        let downloaded = catalog.downloadedBooks()
        if !downloaded.isEmpty {
            let items = downloaded.prefix(12).map { book -> CPListItem in
                let detail = book.chapters == 1 ? "1 capítulo" : "\(book.chapters) capítulos"
                let item = CPListItem(text: book.name, detailText: detail)
                item.handler = { [weak self] _, completion in
                    Task { @MainActor in
                        self?.pushChapters(for: book, catalog: catalog)
                        completion()
                    }
                }
                return item
            }
            sections.append(CPListSection(items: items, header: "Baixados", sectionIndexTitle: nil))
        }

        return CPListTemplate(title: CarPlayBibleCatalog.artistName, sections: sections)
    }

    private func buildBookListTemplate(
        title: String,
        books: [CarPlayBibleCatalog.Book],
        catalog: CarPlayBibleCatalog
    ) -> CPListTemplate {
        let items = books.map { book -> CPListItem in
            let detail = book.chapters == 1 ? "1 capítulo" : "\(book.chapters) capítulos"
            let item = CPListItem(text: book.name, detailText: detail)
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.pushChapters(for: book, catalog: catalog)
                    completion()
                }
            }
            return item
        }
        return CPListTemplate(title: title, sections: [CPListSection(items: items)])
    }

    private func pushChapters(for book: CarPlayBibleCatalog.Book, catalog: CarPlayBibleCatalog) {
        let items = (1...book.chapters).map { chapter -> CPListItem in
            let isOffline = catalog.localAudioURL(for: book, chapter: chapter) != nil
            let detail = isOffline ? "Baixado" : nil
            let item = CPListItem(text: "\(book.name) \(chapter)", detailText: detail)
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.startPlayback(book: book, chapter: chapter, catalog: catalog)
                    completion()
                }
            }
            return item
        }
        let template = CPListTemplate(title: book.name, sections: [CPListSection(items: items)])
        interfaceController?.pushTemplate(template, animated: true, completion: nil)
    }

    private func startPlayback(book: CarPlayBibleCatalog.Book, chapter: Int, catalog: CarPlayBibleCatalog) {
        CarPlayPlaybackManager.shared.play(book: book, chapter: chapter, catalog: catalog)
        interfaceController?.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }
}
