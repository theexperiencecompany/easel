// What Blood said about the projects, and who wants to know.
#import "easel.h"

NSString *const kHome = @"home";
NSNotificationName const kProjectsChanged = @"EaselProjectsChanged";
NSNotificationName const kTabsChanged = @"EaselTabsChanged";
NSNotificationName const kSectionsChanged = @"EaselSectionsChanged";
NSNotificationName const kServerChanged = @"EaselServerChanged";
NSNotificationName const kServerGone = @"EaselServerGone";
NSArray<EaselProject *> *g_projects;
NSArray<NSString *> *g_tabs;
NSString *g_active;
NSString *g_problem = @"", *g_server_problem = @"";

@implementation EaselProject
@end

@implementation EaselSection
@end

static NSMutableDictionary<NSString *, NSArray<EaselSection *> *> *g_sections;
static NSMutableDictionary<NSString *, NSString *> *g_section_text;

NSArray<EaselSection *> *sections_of(NSString *ident) { return g_sections[ident] ?: @[]; }

// One section a line: its group, or nothing, its title, and how many designs it has.
void easel_sections(const uint8_t *ident, size_t ident_len, const uint8_t *rows, size_t rows_len) {
    NSString *project = text_of(ident, ident_len), *text = text_of(rows, rows_len);
    if ([g_section_text[project] isEqualToString:text]) return;
    if (!g_sections) {
        g_sections = [NSMutableDictionary new];
        g_section_text = [NSMutableDictionary new];
    }
    NSMutableArray *all = [NSMutableArray new];
    for (NSString *row in [text componentsSeparatedByString:@"\n"]) {
        NSArray<NSString *> *f = [row componentsSeparatedByString:@"\t"];
        if (f.count != 3) continue;
        EaselSection *s = [EaselSection new];
        s.group = f[0];
        s.title = f[1];
        s.designs = f[2].integerValue;
        [all addObject:s];
    }
    g_sections[project] = all;
    g_section_text[project] = text;
    [NSNotificationCenter.defaultCenter postNotificationName:kSectionsChanged object:nil];
}

EaselProject *project_of(NSString *ident) {
    for (EaselProject *p in g_projects) if ([p.ident isEqualToString:ident]) return p;
    return nil;
}

// One project a line: id, title, branch, when it changed, open comments, when its cover was taken, its folder,
// what it is listed under, whether it is pinned, and whether it changed since it was on screen.
void easel_projects(const uint8_t *rows, size_t rows_len, const uint8_t *problem, size_t problem_len) {
    static NSString *shown;
    NSString *list = text_of(rows, rows_len), *trouble = text_of(problem, problem_len);
    if ([list isEqualToString:shown] && [trouble isEqualToString:g_problem]) return;
    shown = list;
    NSMutableArray *all = [NSMutableArray new];
    for (NSString *row in [list componentsSeparatedByString:@"\n"]) {
        NSArray<NSString *> *f = [row componentsSeparatedByString:@"\t"];
        if (f.count != 10) continue;
        EaselProject *p = [EaselProject new];
        p.ident = f[0];
        p.title = f[1];
        p.branch = f[2];
        p.when = f[3];
        p.open = f[4].integerValue;
        p.cover = f[5];
        p.dir = f[6];
        p.place = f[7];
        p.pinned = [f[8] isEqualToString:@"1"];
        p.news = [f[9] isEqualToString:@"1"];
        [all addObject:p];
    }
    g_projects = all;
    g_problem = trouble;
    [NSNotificationCenter.defaultCenter postNotificationName:kProjectsChanged object:nil];
}

// The open projects, one id per line, and the one on screen.
void easel_tabs(const uint8_t *ids, size_t ids_len, const uint8_t *active, size_t active_len) {
    NSString *list = text_of(ids, ids_len), *now = text_of(active, active_len);
    NSArray *tabs = list.length ? [list componentsSeparatedByString:@"\n"] : @[];
    if ([tabs isEqualToArray:g_tabs] && [now isEqualToString:g_active]) return;
    g_tabs = tabs;
    g_active = now;
    [NSNotificationCenter.defaultCenter postNotificationName:kTabsChanged object:nil];
}

void easel_server_problem(const uint8_t *text, size_t len) {
    g_server_problem = text_of(text, len);
    [NSNotificationCenter.defaultCenter postNotificationName:kServerChanged object:nil];
}
