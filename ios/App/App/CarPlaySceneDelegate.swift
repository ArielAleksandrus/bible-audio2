import CarPlay
import UIKit

/// CarPlay Audio entry point (`CPTemplateApplicationSceneDelegate`).
///
/// Presents a `CPTabBarTemplate` with the reading plans, quick access (Continuar, Baixados, Salmos),
/// Antigo Testamento, and Novo Testamento. Selecting a chapter starts playback
/// through `CarPlayPlaybackManager` and opens `CPNowPlayingTemplate.shared`.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var interfaceController: CPInterfaceController?
    private var plansTab: CPListTemplate?
    private var homeTab: CPListTemplate?
    /// What "Continue" shows, to rebuild the tab only when it changes.
    private var homeResume: String?
    /// The open plan's days, to show a chapter as soon as it is heard.
    private var openPlan: (id: String, template: CPListTemplate)?

    nonisolated func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        Task { @MainActor in
            self.interfaceController = interfaceController
            CarPlayPlaybackManager.shared.onPlanProgress = { [weak self] in
                self?.refreshPlans()
                self?.refreshHome()
            }
            CarPlayPlaybackManager.shared.onLastChanged = { [weak self] in self?.refreshHome() }
            CarPlayPlaybackManager.shared.carConnected()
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
            self.plansTab = nil
            self.openPlan = nil
            self.homeTab = nil
            CarPlayPlaybackManager.shared.onPlanProgress = nil
            CarPlayPlaybackManager.shared.onLastChanged = nil
            CarPlayPlaybackManager.shared.carDisconnected()
        }
    }

    private func buildRootTabBar() -> CPTabBarTemplate {
        let catalog = CarPlayBibleCatalog.load()

        let homeTab = CPListTemplate(title: CarPlayBibleCatalog.artistName, sections: homeSections(catalog: catalog))
        self.homeTab = homeTab
        homeResume = resumeText(catalog: catalog)
        homeTab.tabTitle = catalog.labels.home
        homeTab.tabImage = UIImage(systemName: "book.fill")

        let otTab = buildBookListTemplate(
            title: catalog.labels.oldTestament,
            books: catalog.oldTestamentBooks,
            catalog: catalog
        )
        otTab.tabTitle = catalog.labels.oldShort
        otTab.tabImage = UIImage(systemName: "scroll.fill")

        let ntTab = buildBookListTemplate(
            title: catalog.labels.newTestament,
            books: catalog.newTestamentBooks,
            catalog: catalog
        )
        ntTab.tabTitle = catalog.labels.newShort
        ntTab.tabImage = UIImage(systemName: "books.vertical.fill")

        // An audio app may have four tabs at most.
        guard !catalog.plans.isEmpty else {
            return CPTabBarTemplate(templates: [homeTab, otTab, ntTab])
        }
        let plans = CPListTemplate(title: catalog.labels.plans, sections: planSections(catalog: catalog))
        plans.tabTitle = catalog.labels.plans
        plans.tabImage = UIImage(systemName: "calendar")
        plansTab = plans
        return CPTabBarTemplate(templates: [plans, homeTab, otTab, ntTab])
    }

    private func planSections(catalog: CarPlayBibleCatalog) -> [CPListSection] {
        let items = catalog.plans.map { plan -> CPListItem in
            let detail: String
            if plan.started, let current = plan.currentDay {
                detail = catalog.labels.dayOfTotal(current.day, plan.days.count)
            } else {
                detail = catalog.labels.dayCount(plan.days.count)
            }
            let item = CPListItem(text: plan.title, detailText: detail)
            let planId = plan.id
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.pushDays(planId: planId)
                    completion()
                }
            }
            return item
        }
        return [CPListSection(items: items)]
    }

    private func pushDays(planId: String) {
        let catalog = CarPlayBibleCatalog.load()
        guard let plan = catalog.plans.first(where: { $0.id == planId }) else { return }
        let template = CPListTemplate(title: plan.title, sections: daySections(of: plan, catalog: catalog))
        openPlan = (id: planId, template: template)
        interfaceController?.pushTemplate(template, animated: true, completion: nil)
    }

    /// The day the listener is on, ready to play, and then every day of the plan.
    private func daySections(of plan: CarPlayBibleCatalog.ReadingPlan, catalog: CarPlayBibleCatalog) -> [CPListSection] {
        func dayItem(_ day: CarPlayBibleCatalog.PlanDay, title: String) -> CPListItem {
            let item = CPListItem(text: title, detailText: catalog.chapterNames(of: day))
            let planId = plan.id
            let dayNumber = day.day
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.startPlan(planId: planId, day: dayNumber)
                    completion()
                }
            }
            return item
        }
        var sections: [CPListSection] = []
        if plan.started, let current = plan.currentDay {
            let item = dayItem(current, title: catalog.labels.dayName(current.day))
            sections.append(CPListSection(items: [item], header: catalog.labels.resume, sectionIndexTitle: nil))
        }
        let items = plan.days.map { day in
            dayItem(day, title: (day.isHeard ? "✓ " : "") + catalog.labels.dayName(day.day))
        }
        sections.append(CPListSection(items: items, header: catalog.labels.dayCount(plan.days.count), sectionIndexTitle: nil))
        return sections
    }

    private func startPlan(planId: String, day: Int) {
        // Read again: what was heard since the list was built changes where the day starts.
        let catalog = CarPlayBibleCatalog.load()
        guard let plan = catalog.plans.first(where: { $0.id == planId }),
              let chosen = plan.days.first(where: { $0.day == day }) else { return }
        let queue = catalog.queue(for: plan, day: chosen)
        guard !queue.items.isEmpty else { return }
        CarPlayPlaybackManager.shared.play(queue, catalog: catalog)
        showNowPlaying()
    }

    /// The chapter "Continue" starts at and, in a plan, the plan and the day.
    private func resumeText(catalog: CarPlayBibleCatalog) -> String? {
        guard let queue = catalog.resumeQueue() else { return nil }
        let item = queue.items[queue.start]
        let chapter = "\(item.book.name) \(item.chapter)"
        guard let plan = item.plan else { return chapter }
        return "\(chapter)\n\(plan.title) · \(catalog.labels.dayName(plan.day))"
    }

    private func refreshHome() {
        let catalog = CarPlayBibleCatalog.load()
        let resume = resumeText(catalog: catalog)
        guard let homeTab, resume != homeResume else { return }
        homeResume = resume
        homeTab.updateSections(homeSections(catalog: catalog))
    }

    private func refreshPlans() {
        let catalog = CarPlayBibleCatalog.load()
        plansTab?.updateSections(planSections(catalog: catalog))
        if let openPlan, let plan = catalog.plans.first(where: { $0.id == openPlan.id }) {
            openPlan.template.updateSections(daySections(of: plan, catalog: catalog))
        }
    }

    private func homeSections(catalog: CarPlayBibleCatalog) -> [CPListSection] {
        var sections: [CPListSection] = []

        if let resume = resumeText(catalog: catalog) {
            let lines = resume.split(separator: "\n", maxSplits: 1).map(String.init)
            let item = CPListItem(text: lines[0], detailText: lines.count > 1 ? lines[1] : catalog.labels.resumeHint)
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    // Read again: something else may have been heard since the list was built.
                    if CarPlayPlaybackManager.shared.resumeLast() { self?.showNowPlaying() }
                    completion()
                }
            }
            sections.append(CPListSection(items: [item], header: catalog.labels.resume, sectionIndexTitle: nil))
        }

        if let psalms = catalog.psalmsBook {
            let psalmsItem = CPListItem(text: psalms.name, detailText: catalog.labels.chapterCount(psalms.chapters))
            psalmsItem.handler = { [weak self] _, completion in
                Task { @MainActor in
                    self?.pushChapters(for: psalms, catalog: catalog)
                    completion()
                }
            }
            sections.append(CPListSection(items: [psalmsItem], header: catalog.labels.quickAccess, sectionIndexTitle: nil))
        }

        let downloaded = catalog.downloadedBooks()
        if !downloaded.isEmpty {
            let items = downloaded.prefix(12).map { book -> CPListItem in
                let detail = catalog.labels.chapterCount(book.chapters)
                let item = CPListItem(text: book.name, detailText: detail)
                item.handler = { [weak self] _, completion in
                    Task { @MainActor in
                        self?.pushChapters(for: book, catalog: catalog)
                        completion()
                    }
                }
                return item
            }
            sections.append(CPListSection(items: items, header: catalog.labels.downloaded, sectionIndexTitle: nil))
        }

        return sections
    }

    private func buildBookListTemplate(
        title: String,
        books: [CarPlayBibleCatalog.Book],
        catalog: CarPlayBibleCatalog
    ) -> CPListTemplate {
        let items = books.map { book -> CPListItem in
            let detail = catalog.labels.chapterCount(book.chapters)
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
            let detail = isOffline ? catalog.labels.downloadedOne : nil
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
        CarPlayPlaybackManager.shared.play(catalog.queue(for: book, chapter: chapter), catalog: catalog)
        showNowPlaying()
    }

    private func showNowPlaying() {
        // CarPlay raises an exception when a template already on screen is pushed again.
        guard let interfaceController,
              !interfaceController.templates.contains(where: { $0 === CPNowPlayingTemplate.shared }) else { return }
        interfaceController.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }
}
