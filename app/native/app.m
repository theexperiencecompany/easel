// Starting, the run loop, the menu bar, the server.
#import "easel.h"
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>

NSString *g_state, *g_base;
static NSMutableArray<NSString *> *g_news;

NSString *text_of(const uint8_t *bytes, size_t len) {
    return [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding] ?: @"";
}

void post(NSString *line) {
    if ([g_news containsObject:line]) return;
    [g_news addObject:line];
    [NSApp stop:nil];
    // `stop` takes hold after the next event, and there may be none for hours.
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0
                                    windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:YES];
}

void note(NSString *line) {
    NSString *path = [g_state stringByAppendingString:@"/app.log"];
    NSString *when = [NSISO8601DateFormatter stringFromDate:NSDate.date timeZone:NSTimeZone.localTimeZone formatOptions:NSISO8601DateFormatWithInternetDateTime];
    NSData *bytes = [[NSString stringWithFormat:@"%@ %@\n", when, line] dataUsingEncoding:NSUTF8StringEncoding];
    int fd = open(path.fileSystemRepresentation, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0644);
    if (fd < 0) return;
    (void)write(fd, bytes.bytes, bytes.length);
    close(fd);
}

void easel_note(const uint8_t *line, size_t len) { note(text_of(line, len)); }

@interface EaselApp : NSObject <NSApplicationDelegate>
@end

@implementation EaselApp
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
- (void)applicationDidBecomeActive:(NSNotification *)n { check_server(); }
- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app { return YES; }
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible { return YES; }
@end

static EaselApp *g_app;

void easel_start(const uint8_t *state, size_t state_len, const uint8_t *base, size_t base_len) {
    g_news = [NSMutableArray new];
    g_state = text_of(state, state_len).stringByStandardizingPath;
    g_base = text_of(base, base_len);
    g_app = [EaselApp new];
    [NSApplication sharedApplication].delegate = g_app;
    // The bubble of a correction takes the next click for itself, wherever that was meant to go.
    [NSUserDefaults.standardUserDefaults registerDefaults:@{@"WebAutomaticSpellingCorrectionEnabled" : @NO}];
    NSApp.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    add_menus();
    // Only what is on Home gets old while nothing happens.
    NSTimer *clock = [NSTimer scheduledTimerWithTimeInterval:60 repeats:YES block:^(NSTimer *t) {
        if (NSApp.active) post(@"files");
    }];
    clock.tolerance = 20;
}

// ---- one Easel for each state folder

// Claims the folder for as long as this process lives, however it ends. 0 when another Easel has it:
// the same app opened again, or a copy of it from somewhere else.
uint32_t easel_claim(const uint8_t *state, size_t len) {
    NSString *path = [text_of(state, len) stringByAppendingString:@"/app.lock"];
    // Closed in every program this one starts, or the server would hold the claim after the app is gone.
    int fd = open(path.fileSystemRepresentation, O_RDWR | O_CREAT | O_CLOEXEC, 0644);
    // Without the file nobody can tell, and an app that does not open is worse than two.
    if (fd < 0) return 1;
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
        close(fd);
        return 0;
    }
    NSData *pid = [@(getpid()).stringValue dataUsingEncoding:NSUTF8StringEncoding];
    ftruncate(fd, 0);
    pwrite(fd, pid.bytes, pid.length, 0);
    return 1;
}

// Brings the Easel that has the folder to the front, if this one was opened to be there itself:
// `open -g` leaves both where they are.
void easel_forward(const uint8_t *state, size_t len) {
    NSString *path = [text_of(state, len) stringByAppendingString:@"/app.lock"];
    [NSApplication sharedApplication];
    [NSApp finishLaunching];
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:0.5];
    while (!NSApp.active && until.timeIntervalSinceNow > 0) {
        NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:until inMode:NSDefaultRunLoopMode dequeue:YES];
        if (e) [NSApp sendEvent:e];
    }
    pid_t pid = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil].intValue;
    NSRunningApplication *other = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (!NSApp.active || !other) return;
    [NSApp yieldActivationToApplication:other];
    [other activateFromApplication:NSRunningApplication.currentApplication options:NSApplicationActivateAllWindows];
}

// Runs the app until there is news, and puts one line of it in `out`.
uint64_t easel_run(uint8_t *out, size_t cap) {
    while (g_news.count == 0) {
        @autoreleasepool { [NSApp run]; }
    }
    NSData *line = [g_news[0] dataUsingEncoding:NSUTF8StringEncoding];
    [g_news removeObjectAtIndex:0];
    size_t n = MIN(line.length, cap);
    memcpy(out, line.bytes, n);
    return n;
}

void easel_quit(void) { [NSApp terminate:nil]; }

uint32_t easel_trash(const uint8_t *path, size_t len) {
    NSError *why;
    if ([NSFileManager.defaultManager trashItemAtURL:[NSURL fileURLWithPath:text_of(path, len)] resultingItemURL:nil error:&why]) return 1;
    [NSApp presentError:why];
    return 0;
}

void easel_reveal(const uint8_t *path, size_t len) {
    [NSWorkspace.sharedWorkspace selectFile:nil inFileViewerRootedAtPath:text_of(path, len)];
}

// ---- the menu bar

static NSMenu *menu(NSString *title) {
    NSMenuItem *top = [NSMenuItem new];
    top.submenu = [[NSMenu alloc] initWithTitle:title];
    [NSApp.mainMenu addItem:top];
    return top.submenu;
}

static NSMenuItem *item(NSMenu *in, NSString *title, NSString *symbol, SEL action, NSString *key, NSEventModifierFlags mods) {
    NSMenuItem *i = [in addItemWithTitle:title action:action keyEquivalent:key];
    i.keyEquivalentModifierMask = mods;
    if (symbol) i.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
    return i;
}

// A second key for something the menu already shows.
static NSMenuItem *quiet(NSMenuItem *i) {
    i.hidden = YES;
    i.allowsKeyEquivalentWhenHidden = YES;
    return i;
}

void add_menus(void) {
    const NSEventModifierFlags cmd = NSEventModifierFlagCommand, shift = NSEventModifierFlagShift, ctrl = NSEventModifierFlagControl;
    NSApp.mainMenu = [NSMenu new];
    NSMenu *app = menu(@"Easel");
    item(app, @"About Easel", @"info.circle", @selector(orderFrontStandardAboutPanel:), @"", 0);
    [app addItem:NSMenuItem.separatorItem];
    item(app, @"Hide Easel", nil, @selector(hide:), @"h", cmd);
    item(app, @"Hide Others", nil, @selector(hideOtherApplications:), @"h", cmd | NSEventModifierFlagOption);
    item(app, @"Show All", nil, @selector(unhideAllApplications:), @"", 0);
    [app addItem:NSMenuItem.separatorItem];
    item(app, @"Quit Easel", nil, @selector(terminate:), @"q", cmd);

    NSMenu *file = menu(@"File");
    item(file, @"Search…", @"magnifyingglass", @selector(find:), @"k", cmd);
    item(file, @"Show in Finder", @"folder", @selector(showInFinder:), @"r", cmd | shift);
    [file addItem:NSMenuItem.separatorItem];
    item(file, @"Close Tab", @"xmark", @selector(closeTab:), @"w", cmd);

    NSMenu *edit = menu(@"Edit");
    item(edit, @"Undo", @"arrow.uturn.backward", @selector(undo:), @"z", cmd);
    item(edit, @"Redo", @"arrow.uturn.forward", @selector(redo:), @"z", cmd | shift);
    [edit addItem:NSMenuItem.separatorItem];
    item(edit, @"Cut", @"scissors", @selector(cut:), @"x", cmd);
    item(edit, @"Copy", @"document.on.document", @selector(copy:), @"c", cmd);
    item(edit, @"Paste", @"document.on.clipboard", @selector(paste:), @"v", cmd);
    item(edit, @"Select All", @"character.textbox", @selector(selectAll:), @"a", cmd);

    NSMenu *view = menu(@"View");
    item(view, @"Home", @"house", @selector(goHome:), @"h", cmd | shift);
    [view addItem:NSMenuItem.separatorItem];
    item(view, @"Show Sidebar", @"sidebar.leading", @selector(toggleSidebar:), @"s", cmd | ctrl);
    quiet(item(view, @"Show Sidebar", nil, @selector(toggleSidebar:), @"b", cmd));
    item(view, @"Show Sections", @"sidebar.trailing", @selector(toggleInspector:), @"0", cmd | NSEventModifierFlagOption);
    [view addItem:NSMenuItem.separatorItem];
    item(view, @"Zoom In", @"plus.magnifyingglass", @selector(zoomIn:), @"+", cmd);
    quiet(item(view, @"Zoom In", nil, @selector(zoomIn:), @"=", cmd));
    item(view, @"Zoom Out", @"minus.magnifyingglass", @selector(zoomOut:), @"-", cmd);
    item(view, @"Actual Size", @"1.magnifyingglass", @selector(zoomToFull:), @"0", cmd);
    item(view, @"Show Everything", @"arrow.down.right.and.arrow.up.left", @selector(showAll:), @"1", cmd | NSEventModifierFlagOption);
    item(view, @"Show the Chosen Design", @"viewfinder", @selector(showChosen:), @"2", cmd | NSEventModifierFlagOption);
    [view addItem:NSMenuItem.separatorItem];
    item(view, @"Pictures Only", @"photo", @selector(togglePicturesOnly:), @"p", cmd | shift);
    [view addItem:NSMenuItem.separatorItem];
    item(view, @"Enter Full Screen", @"arrow.up.left.and.arrow.down.right", @selector(toggleFullScreen:), @"f", cmd | ctrl);

    NSMenu *window = menu(@"Window");
    item(window, @"Minimize", nil, @selector(performMiniaturize:), @"m", cmd);
    item(window, @"Zoom", nil, @selector(performZoom:), @"", 0);
    [window addItem:NSMenuItem.separatorItem];
    // Shift turns a tab into the back tab character, 0x19.
    item(window, @"Show Previous Tab", @"chevron.backward", @selector(previousTab:), @"\x19", ctrl | shift);
    item(window, @"Show Next Tab", @"chevron.forward", @selector(nextTab:), @"\t", ctrl);
    for (int n = 1; n <= 9; n++) {
        NSString *key = [NSString stringWithFormat:@"%d", n];
        quiet(item(window, [@"Tab " stringByAppendingString:key], nil, @selector(selectTab:), key, cmd)).tag = n;
    }
    NSApp.windowsMenu = window;
}

// ---- the server

static NSTask *g_serve;

// Runs this program again as `Easel serve`, which starts the server and waits for its first answer,
// so that the window never waits.
void start_server(void) {
    if (g_serve) return;
    NSTask *t = [NSTask new];
    t.executableURL = NSBundle.mainBundle.executableURL;
    t.arguments = @[ @"serve" ];
    NSPipe *said = [NSPipe pipe];
    t.standardError = said;
    t.terminationHandler = ^(NSTask *done) {
        NSData *text = [said.fileHandleForReading readDataToEndOfFile];
        dispatch_async(dispatch_get_main_queue(), ^{
            g_serve = nil;
            if (done.terminationStatus == 0) return;
            NSString *why = [[NSString alloc] initWithData:text encoding:NSUTF8StringEncoding] ?: @"";
            why = [why stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            post([@"server failed " stringByAppendingString:[why stringByReplacingOccurrencesOfString:@"\n" withString:@" "]]);
        });
    };
    if ([t launchAndReturnError:nil]) g_serve = t;
}

void check_server(void) {
    NSURL *health = [NSURL URLWithString:[g_base stringByAppendingString:@"/api/health"]];
    [[NSURLSession.sharedSession dataTaskWithURL:health completionHandler:^(NSData *data, NSURLResponse *answer, NSError *error) {
        if (error.code != NSURLErrorCannotConnectToHost) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (g_serve) return;
            start_server();
            [NSNotificationCenter.defaultCenter postNotificationName:kServerGone object:nil];
        });
    }] resume];
}
