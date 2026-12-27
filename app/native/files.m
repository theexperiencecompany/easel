// Watching the projects' folders.
#import "easel.h"
#import <CoreServices/CoreServices.h>
#include <fcntl.h>

static FSEventStreamRef g_stream;
static NSString *g_folders;

static void changed(ConstFSEventStreamRef s, void *info, size_t n, void *paths, const FSEventStreamEventFlags *f, const FSEventStreamEventId *ids) {
    // Of the state folder only the top and the project list matter: pictures and caches change all the time.
    const char *state = info, **where = paths;
    size_t len = strlen(state);
    for (size_t i = 0; i < n; i++) {
        if (strncmp(where[i], state, len) == 0 && where[i][len] != 0 && strncmp(where[i] + len, "projects/", 9) != 0) continue;
        return post(@"files");
    }
}

// The state folder itself is watched directly too: `easel open` must act at once, and the service behind
// FSEvents falls many seconds behind while a Mac is busy.
static void watch_state(const char *path) {
    static dispatch_source_t source;
    int fd = source ? -1 : open(path, O_EVTONLY);
    if (fd < 0) return;
    source = dispatch_source_create(DISPATCH_SOURCE_TYPE_VNODE, (uintptr_t)fd, DISPATCH_VNODE_WRITE, dispatch_get_main_queue());
    dispatch_source_set_event_handler(source, ^{
        for (NSString *asks in @[ @"open", @"look" ]) if (access([g_state stringByAppendingPathComponent:asks].fileSystemRepresentation, F_OK) == 0) return post(@"files");
    });
    dispatch_resume(source);
}

// Watches these folders, one path per line and the state folder first. The same list again changes nothing.
void easel_watch(const uint8_t *folders, size_t len) {
    NSString *list = text_of(folders, len);
    if ([list isEqualToString:g_folders]) return;
    g_folders = list;
    if (g_stream) {
        FSEventStreamStop(g_stream);
        FSEventStreamInvalidate(g_stream);
        FSEventStreamRelease(g_stream);
        g_stream = NULL;
    }
    NSArray *all = [list componentsSeparatedByString:@"\n"];
    static char state[PATH_MAX + 1];
    if (!realpath([all[0] fileSystemRepresentation], state)) return;
    watch_state(state);
    strlcat(state, "/", sizeof state);
    FSEventStreamContext context = {.info = state};
    g_stream = FSEventStreamCreate(NULL, changed, &context, (__bridge CFArrayRef)all, kFSEventStreamEventIdSinceNow, 0.15, kFSEventStreamCreateFlagNone);
    FSEventStreamSetDispatchQueue(g_stream, dispatch_get_main_queue());
    FSEventStreamStart(g_stream);
}
