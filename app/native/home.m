// Home: every project's picture, title and when it changed.
#import "easel.h"
#import <ImageIO/ImageIO.h>

static const CGFloat kCardMin = 260, kCardGap = 24, kEdge = 24, kWords = 48;
static const CGFloat kRing = 4;        // Between a picture chosen with the keyboard and the ring around it.
static const int kPictureSize = 1280;  // Pixels along the longer side; a card is at most 540 points wide.
static const CGFloat kEdgeAtRest = 0.1, kEdgeUnderPointer = 0.3;

@interface EaselCardView : NSView
@property (nonatomic, weak) CALayer *edge;
@end

@implementation EaselCardView
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    for (NSTrackingArea *old in self.trackingAreas) [self removeTrackingArea:old];
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInActiveApp | NSTrackingInVisibleRect owner:self userInfo:nil]];
}
- (void)mouseEntered:(NSEvent *)e { self.edge.borderColor = [NSColor colorWithWhite:1 alpha:kEdgeUnderPointer].CGColor; }
- (void)mouseExited:(NSEvent *)e { self.edge.borderColor = [NSColor colorWithWhite:1 alpha:kEdgeAtRest].CGColor; }
- (void)resetCursorRects { [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor]; }
@end

@interface EaselCard : NSCollectionViewItem
@property (nonatomic) NSView *ring, *picture;
@property (nonatomic) NSImageView *blank;
@property (nonatomic) EaselLabel *name, *when, *branch;
@property (nonatomic) NSString *shown;
@end

@implementation EaselCard

- (void)loadView {
    EaselCardView *v = [EaselCardView new];
    self.ring = [NSView new];
    self.picture = [NSView new];
    self.blank = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"rectangle.on.rectangle" accessibilityDescription:nil]];
    self.blank.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:28 weight:NSFontWeightLight];
    self.blank.contentTintColor = NSColor.quaternaryLabelColor;
    self.name = label([NSFont systemFontOfSize:13 weight:NSFontWeightSemibold], NSColor.labelColor);
    self.when = label([NSFont systemFontOfSize:12], NSColor.secondaryLabelColor);
    self.branch = label([NSFont systemFontOfSize:12], NSColor.secondaryLabelColor);
    self.branch.lineBreakMode = NSLineBreakByTruncatingMiddle;
    [self.when setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    for (NSView *part in @[ self.ring, self.picture ]) {
        part.wantsLayer = YES;
        part.layer.cornerCurve = kCACornerCurveContinuous;
    }
    self.ring.layer.cornerRadius = 10 + kRing;
    self.picture.layer.cornerRadius = 10;
    self.picture.layer.masksToBounds = YES;
    self.picture.layer.contentsGravity = kCAGravityResizeAspectFill;
    // A whole point: on a display with one pixel for each, half a point only shows in the corners.
    self.picture.layer.borderWidth = 1;
    self.picture.layer.borderColor = [NSColor colorWithWhite:1 alpha:kEdgeAtRest].CGColor;
    v.edge = self.picture.layer;
    self.picture.layer.backgroundColor = [NSColor.whiteColor colorWithAlphaComponent:0.05].CGColor;
    for (NSView *part in @[ self.ring, self.picture, self.blank, self.name, self.when, self.branch ]) {
        part.translatesAutoresizingMaskIntoConstraints = NO;
        [v addSubview:part];
    }
    [NSLayoutConstraint activateConstraints:@[
        [self.picture.topAnchor constraintEqualToAnchor:v.topAnchor], [self.picture.leadingAnchor constraintEqualToAnchor:v.leadingAnchor],
        [self.picture.trailingAnchor constraintEqualToAnchor:v.trailingAnchor], [self.picture.bottomAnchor constraintEqualToAnchor:v.bottomAnchor constant:-kWords],
        [self.ring.topAnchor constraintEqualToAnchor:self.picture.topAnchor constant:-kRing], [self.ring.bottomAnchor constraintEqualToAnchor:self.picture.bottomAnchor constant:kRing],
        [self.ring.leadingAnchor constraintEqualToAnchor:self.picture.leadingAnchor constant:-kRing], [self.ring.trailingAnchor constraintEqualToAnchor:self.picture.trailingAnchor constant:kRing],
        [self.blank.centerXAnchor constraintEqualToAnchor:self.picture.centerXAnchor], [self.blank.centerYAnchor constraintEqualToAnchor:self.picture.centerYAnchor],
        [self.name.topAnchor constraintEqualToAnchor:self.picture.bottomAnchor constant:10],
        [self.name.leadingAnchor constraintEqualToAnchor:v.leadingAnchor], [self.name.trailingAnchor constraintEqualToAnchor:v.trailingAnchor],
        [self.when.topAnchor constraintEqualToAnchor:self.name.bottomAnchor constant:2], [self.when.leadingAnchor constraintEqualToAnchor:v.leadingAnchor],
        [self.branch.firstBaselineAnchor constraintEqualToAnchor:self.when.firstBaselineAnchor],
        [self.branch.leadingAnchor constraintEqualToAnchor:self.when.trailingAnchor constant:4], [self.branch.trailingAnchor constraintLessThanOrEqualToAnchor:v.trailingAnchor],
    ]];
    self.view = v;
}

- (void)show:(EaselProject *)p {
    self.name.stringValue = p.title;
    self.when.stringValue = p.news ? [@"Changed · " stringByAppendingString:p.when] : p.when;
    self.when.textColor = p.news ? fresh() : NSColor.secondaryLabelColor;
    self.branch.stringValue = p.place;
    self.view.toolTip = p.branch;
    self.view.accessibilityLabel = p.title;
    NSString *want = p.cover.length ? [NSString stringWithFormat:@"%@/shots/%@/cover.l.jpg", g_state, p.ident] : @"";
    NSString *version = [want stringByAppendingString:p.cover];
    if ([version isEqualToString:self.shown]) return;
    self.shown = version;
    self.blank.hidden = want.length > 0;
    if (!want.length) { self.picture.layer.contents = nil; return; }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:want], NULL);
        NSDictionary *opts = @{(id)kCGImageSourceCreateThumbnailFromImageAlways : @YES, (id)kCGImageSourceThumbnailMaxPixelSize : @(kPictureSize)};
        id image = src ? CFBridgingRelease(CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts)) : nil;
        if (src) CFRelease(src);
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![version isEqualToString:self.shown]) return;
            self.picture.layer.contents = image;
            self.blank.hidden = image != nil;
        });
    });
}

- (void)setSelected:(BOOL)selected {
    [super setSelected:selected];
    self.ring.layer.borderWidth = selected ? 3 : 0;
    self.ring.layer.borderColor = NSColor.controlAccentColor.CGColor;
}
@end

@interface EaselGrid : NSCollectionView
@end

@implementation EaselGrid
- (void)openSelected {
    NSIndexPath *at = self.selectionIndexPaths.anyObject;
    if (at && at.item < (NSInteger)g_projects.count) post([@"open " stringByAppendingString:g_projects[(NSUInteger)at.item].ident]);
}
- (NSIndexPath *)under:(NSEvent *)e { return [self indexPathForItemAtPoint:[self convertPoint:e.locationInWindow fromView:nil]]; }
// One click opens, as in the list beside it. Choosing without opening is what the arrow keys are for.
- (void)mouseDown:(NSEvent *)e { [self.window makeFirstResponder:self]; }
- (void)mouseUp:(NSEvent *)e {
    NSIndexPath *at = [self under:e];
    if (at && at.item < (NSInteger)g_projects.count) post([@"open " stringByAppendingString:g_projects[(NSUInteger)at.item].ident]);
}
- (NSMenu *)menuForEvent:(NSEvent *)e {
    NSIndexPath *at = [self under:e];
    return at && at.item < (NSInteger)g_projects.count ? project_menu(g_projects[(NSUInteger)at.item].ident) : nil;
}
- (void)keyDown:(NSEvent *)e {
    if ([e.charactersIgnoringModifiers isEqualToString:@"\r"]) [self openSelected];
    else [super keyDown:e];
}
@end

@interface EaselHome () <NSCollectionViewDataSource>
@property (nonatomic, readwrite) NSCollectionView *grid;
@property (nonatomic) NSView *message;
@property (nonatomic) NSArray<NSString *> *order;
@end

@implementation EaselHome

- (void)loadView {
    NSCollectionViewCompositionalLayout *layout = [[NSCollectionViewCompositionalLayout alloc]
        initWithSectionProvider:^NSCollectionLayoutSection *(NSInteger section, id<NSCollectionLayoutEnvironment> env) {
            CGFloat room = env.container.effectiveContentSize.width - kEdge * 2;
            NSInteger columns = MAX(1, (NSInteger)((room + kCardGap) / (kCardMin + kCardGap)));
            CGFloat width = (room - kCardGap * (columns - 1)) / columns;
            NSCollectionLayoutSize *size = [NSCollectionLayoutSize sizeWithWidthDimension:[NSCollectionLayoutDimension absoluteDimension:width]
                                                                          heightDimension:[NSCollectionLayoutDimension absoluteDimension:round(width * 0.625) + kWords]];
            NSCollectionLayoutSize *line = [NSCollectionLayoutSize sizeWithWidthDimension:[NSCollectionLayoutDimension fractionalWidthDimension:1]
                                                                          heightDimension:size.heightDimension];
            NSCollectionLayoutGroup *group = [NSCollectionLayoutGroup horizontalGroupWithLayoutSize:line subitem:[NSCollectionLayoutItem itemWithLayoutSize:size] count:columns];
            group.interItemSpacing = [NSCollectionLayoutSpacing fixedSpacing:kCardGap];
            NSCollectionLayoutSection *out = [NSCollectionLayoutSection sectionWithGroup:group];
            out.interGroupSpacing = 20;
            out.contentInsets = NSDirectionalEdgeInsetsMake(20, kEdge, kEdge, kEdge);
            return out;
        }];
    self.grid = [EaselGrid new];
    self.grid.collectionViewLayout = layout;
    self.grid.dataSource = self;
    self.grid.selectable = YES;
    self.grid.backgroundColors = @[ NSColor.clearColor ];
    [self.grid registerClass:EaselCard.class forItemWithIdentifier:@"card"];
    NSScrollView *scroll = [NSScrollView new];
    scroll.documentView = self.grid;
    scroll.hasVerticalScroller = YES;
    scroll.drawsBackground = NO;
    scroll.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.view = [NSView new];
    [self.view addSubview:scroll];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(reload) name:kProjectsChanged object:nil];
    [self reload];
}

- (void)reload {
    NSArray *order = [g_projects valueForKey:@"ident"] ?: @[];
    if ([order isEqualToArray:self.order]) {
        // Same cards: change their words in place, so nothing blinks and the selection stays.
        for (NSIndexPath *at in self.grid.indexPathsForVisibleItems) [(EaselCard *)[self.grid itemAtIndexPath:at] show:g_projects[(NSUInteger)at.item]];
    } else {
        self.order = order;
        [self.grid reloadData];
    }
    [self.message removeFromSuperview];
    self.message = nil;
    if (g_problem.length) self.message = message_view(@"exclamationmark.triangle", @"The Projects Cannot Be Listed", g_problem, nil);
    else if (!g_projects.count) self.message = message_view(@"rectangle.on.rectangle", @"No Designs", @"A project appears here when a coding agent runs this command.", @"easel new \"Todo sidebar\"");
    if (!self.message) return;
    [self.view addSubview:self.message];
    [NSLayoutConstraint activateConstraints:@[
        [self.message.centerXAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.centerXAnchor],
        [self.message.centerYAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.centerYAnchor],
    ]];
}

- (NSInteger)collectionView:(NSCollectionView *)v numberOfItemsInSection:(NSInteger)section { return (NSInteger)g_projects.count; }

- (NSCollectionViewItem *)collectionView:(NSCollectionView *)v itemForRepresentedObjectAtIndexPath:(NSIndexPath *)at {
    EaselCard *card = [v makeItemWithIdentifier:@"card" forIndexPath:at];
    [card show:g_projects[(NSUInteger)at.item]];
    return card;
}
@end
