import Foundation

/// Persists macOS / iOS Security-Scoped Bookmarks for user-picked files and
/// folders and maps them cleanly to Positron `selection:<id>` path roots.
final class DocumentBookmarkStore {
    private let defaults: UserDefaults
    private let key = "positron.securityScopedBookmarks"

    init(appGroupId: String = "group.dev.positron.runtime") {
        self.defaults = UserDefaults(suiteName: appGroupId) ?? .standard
    }

    func save(url: URL, selectionId: String) throws {
        #if os(macOS)
        let options: URL.BookmarkCreationOptions = [.withSecurityScope]
        #else
        let options: URL.BookmarkCreationOptions = [.minimalBookmark]
        #endif
        let data = try url.bookmarkData(options: options, includingResourceValuesForKeys: nil, relativeTo: nil)
        var table = defaults.dictionary(forKey: key) as? [String: Data] ?? [:]
        table[selectionId] = data
        defaults.set(table, forKey: key)
    }

    func resolve(selectionId: String) throws -> URL? {
        guard
            let table = defaults.dictionary(forKey: key) as? [String: Data],
            let data = table[selectionId]
        else {
            return nil
        }
        var stale = false
        #if os(macOS)
        let options: URL.BookmarkResolutionOptions = [.withSecurityScope]
        #else
        let options: URL.BookmarkResolutionOptions = []
        #endif
        let url = try URL(resolvingBookmarkData: data, options: options, relativeTo: nil, bookmarkDataIsStale: &stale)
        if stale {
            try? save(url: url, selectionId: selectionId)
        }
        return url
    }

    func revoke(selectionId: String) {
        var table = defaults.dictionary(forKey: key) as? [String: Data] ?? [:]
        table.removeValue(forKey: selectionId)
        defaults.set(table, forKey: key)
    }
}
