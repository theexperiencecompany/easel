// What is on the canvas, and how it looks. The page lays it out; this draws it.
#import "canvas.h"

static const double kMark = 5, kRadius = 12, kRingRoom = 3, kBoxRadius = 28;
static const double kLabel = 32, kBoxPadding = 40, kBoxTitle = 56, kBoxGap = 64, kGroupTitle = 140;  // As in layout.ts, which leaves this room.
// Text is a share of the room the layout keeps for it, up to a full size, so it can never run into anything.
typedef struct { double room, share, most; int weight; } Font;
static const Font kLabelFont = {kLabel, 0.62, 13, 400}, kTitleFont = {kBoxTitle, 0.56, 15, 600}, kLinkFont = {32, 0.85, 13, 500}, kGroupFont = {kGroupTitle, 0.45, 26, 700};
static const double kArrowWidth = 3, kArrowHead = 18, kArrowBend = 22, kSmallestText = 6.5;
enum { kBendPieces = 6 };
static const double kFarText = 11, kFarWidth = 60, kFarRoom = 0.7;  // Far out only groups are named, or boxes where there are none.
static const size_t kKeepMoving = 96u << 20, kKeepResting = 32u << 20;

static const simd_float4 kInk = {0.957f, 0.957f, 0.965f, 1}, kQuiet = {0.647f, 0.647f, 0.69f, 1}, kAccent = {0.039f, 0.518f, 1, 1}, kWarning = {0.941f, 0.627f, 0.294f, 1}, kEdge = {0.14f, 0.14f, 0.14f, 0.14f}, kLink = {0.557f, 0.557f, 0.596f, 1};

typedef struct { CGRect rect; double unit; NSString *title, *note; } Box;
typedef struct { CGPoint *points; int count; double unit; NSString *text; CGPoint at; double room; bool level; } Arrow;

@implementation EaselDesign
@end

@implementation EaselScene {
  @public
    NSDictionary<NSString *, EaselDesign *> *_byName;
    Box *_boxes, *_groups;
    Arrow *_arrows;
    int _boxCount, _groupCount, _arrowCount;
    double _largest;
}

static NSString *text_or_nil(id x) { return [x isKindOfClass:NSString.class] && [x length] ? x : nil; }
static CGRect rect_at(NSArray *a, int i) { return CGRectMake([a[i] doubleValue], [a[i + 1] doubleValue], [a[i + 2] doubleValue], [a[i + 3] doubleValue]); }

// The corners of a line, rounded.
static void bend(Arrow *arrow, NSArray *told, double radius) {
    int n = (int)told.count / 2;
    arrow->points = calloc((size_t)n * (kBendPieces + 1), sizeof(CGPoint));
    for (int i = 0; i < n; i++) {
        CGPoint corner = {[told[i * 2] doubleValue], [told[i * 2 + 1] doubleValue]};
        if (i == 0 || i == n - 1) { arrow->points[arrow->count++] = corner; continue; }
        CGPoint before = {[told[i * 2 - 2] doubleValue], [told[i * 2 - 1] doubleValue]}, after = {[told[i * 2 + 2] doubleValue], [told[i * 2 + 3] doubleValue]};
        double b = hypot(before.x - corner.x, before.y - corner.y), a = hypot(after.x - corner.x, after.y - corner.y), cut = MIN(radius, MIN(a, b) / 2);
        if (cut == 0) { arrow->points[arrow->count++] = corner; continue; }
        CGPoint start = {corner.x + (before.x - corner.x) * cut / b, corner.y + (before.y - corner.y) * cut / b}, end = {corner.x + (after.x - corner.x) * cut / a, corner.y + (after.y - corner.y) * cut / a};
        for (int k = 0; k <= kBendPieces; k++) {
            double s = (double)k / kBendPieces, p = (1 - s) * (1 - s), q = 2 * (1 - s) * s, r = s * s;
            arrow->points[arrow->count++] = (CGPoint){p * start.x + q * corner.x + r * end.x, p * start.y + q * corner.y + r * end.y};
        }
    }
}

- (instancetype)initWith:(NSDictionary *)told pictures:(EaselPictures *)pictures {
    self = [super init];
    NSArray *rows = told[@"frames"];
    NSMutableArray *all = [NSMutableArray arrayWithCapacity:rows.count], *names = [NSMutableArray arrayWithCapacity:rows.count];
    double *versions = calloc(rows.count + 1, sizeof(double));
    os_unfair_lock_lock(&g_pictures);
    for (NSArray *row in rows) {
        EaselDesign *d = [EaselDesign new];
        d->name = row[0];
        d->rect = rect_at(row, 1);
        d->unit = [row[5] doubleValue];
        d->label = text_or_nil(row[6]) ?: d->name;
        d->note = text_or_nil(row[7]);
        d->version = [row[8] doubleValue];
        d->sharp = [row[9] boolValue];
        d->made = [row[10] boolValue];
        d->problem = text_or_nil(row[11]);
        d->mark = [row[12] isKindOfClass:NSNumber.class] ? [row[12] intValue] : -1;
        d->news = [row[13] boolValue];
        d->picture = [pictures named:d->name];
        versions[all.count] = d->version;
        [all addObject:d];
        [names addObject:d->name];
    }
    os_unfair_lock_unlock(&g_pictures);
    [pictures loadSmall:names versions:versions];
    free(versions);
    designs = all;
    _byName = [NSDictionary dictionaryWithObjects:all forKeys:names];
    bounds = rect_at(told[@"bounds"], 0);
    focused = text_or_nil(told[@"focused"]);
    labels = [told[@"labels"] boolValue];
    _largest = 1;
    NSArray *boxes = told[@"boxes"], *groups = told[@"groups"], *arrows = told[@"arrows"];
    _boxes = calloc(boxes.count + 1, sizeof *_boxes);
    for (NSArray *b in boxes) {
        _boxes[_boxCount++] = (Box){rect_at(b, 0), [b[4] doubleValue], b[5], text_or_nil(b[6])};
        _largest = MAX(_largest, [b[4] doubleValue]);
    }
    _groups = calloc(groups.count + 1, sizeof *_groups);
    for (NSArray *g in groups) _groups[_groupCount++] = (Box){rect_at(g, 0), 1, g[4], nil};
    _arrows = calloc(arrows.count + 1, sizeof *_arrows);
    for (NSDictionary *a in arrows) {
        Arrow *to = &_arrows[_arrowCount++];
        to->unit = [a[@"unit"] doubleValue];
        NSArray *points = a[@"points"];
        bend(to, points, kArrowBend * to->unit);
        NSDictionary *label = a[@"label"];
        if (![label isKindOfClass:NSDictionary.class]) continue;
        to->text = label[@"text"];
        to->at = CGPointMake([label[@"x"] doubleValue], [label[@"y"] doubleValue]);
        to->room = [label[@"room"] doubleValue];
        for (NSUInteger i = 3; i < points.count; i += 2) if ([points[i] isEqual:points[i - 2]] && [points[i] doubleValue] == to->at.y) to->level = true;
    }
    return self;
}

- (void)dealloc {
    for (int i = 0; i < _boxCount; i++) _boxes[i].title = _boxes[i].note = nil;
    for (int i = 0; i < _groupCount; i++) _groups[i].title = _groups[i].note = nil;
    for (int i = 0; i < _arrowCount; i++) { _arrows[i].text = nil; free(_arrows[i].points); }
    free(_boxes);
    free(_groups);
    free(_arrows);
}

- (EaselDesign *)designNamed:(NSString *)name { return name ? _byName[name] : nil; }

- (EaselDesign *)designAt:(CGPoint)p camera:(Camera)c {
    CGPoint at = {(p.x - c.x) / c.zoom, (p.y - c.y) / c.zoom};
    for (EaselDesign *d in designs) if (CGRectContainsPoint(CGRectMake(d->rect.origin.x, d->rect.origin.y - kLabel * d->unit, d->rect.size.width, d->rect.size.height + kLabel * d->unit), at)) return d;
    return nil;
}

- (CGRect)boxOf:(NSString *)title {
    for (int i = 0; i < _boxCount; i++) if ([_boxes[i].title isEqualToString:title]) return _boxes[i].rect;
    return CGRectNull;
}
@end

// ---- drawing

static NSString *const kShaders = @"#include <metal_stdlib>\n"
"using namespace metal;\n"
"struct Shape { float4 place, spot, color, form; };\n"
"struct Eye { float4 camera; float2 size; float still; float scale; };\n"
"struct Dot { float4 position [[position]]; float2 at; float2 spot; float2 reach [[flat]]; float4 tint [[flat]]; float3 form [[flat]]; };\n"
"vertex Dot place(uint v [[vertex_id]], uint i [[instance_id]], constant Shape *all [[buffer(0)]], constant Eye &eye [[buffer(1)]]) {\n"
"  Shape s = all[i]; float2 corner = float2(v & 1, v >> 1); Dot o; float2 p;\n"
"  o.tint = s.color; o.form = s.form.xyz; o.spot = 0;\n"
"  if (s.form.x == 4) {\n"
"    float2 a = s.place.xy * eye.camera.z + eye.camera.xy, b = s.place.zw * eye.camera.z + eye.camera.xy; float far = max(length(b - a), .001); float2 along = (b - a) / far;\n"
"    o.reach = float2(far / 2, 0); o.at = (corner * 2 - 1) * (o.reach + s.form.y / 2 + 1); p = (a + b) / 2 + along * o.at.x + float2(-along.y, along.x) * o.at.y;\n"
"  } else {\n"
// Words and what is behind them are given in pixels of the screen, everything else in points of the canvas.
"    bool fixed = s.form.x == 1 || s.form.x == 3; float2 from = fixed ? s.place.xy : s.place.xy * eye.camera.z + eye.camera.xy, extent = fixed ? s.place.zw : s.place.zw * eye.camera.z;\n"
// On whole pixels a picture is as sharp as it was taken. Not while it moves: each would jump on its own.
"    if (eye.still == 1) from = floor(from + .5);\n"
"    if (!fixed) o.form.y *= eye.camera.z;\n"
"    float pad = s.form.x == 2 ? s.form.z + 1 : 0; o.reach = extent / 2; o.at = (corner * 2 - 1) * (o.reach + pad); p = from + o.reach + o.at; o.spot = mix(s.spot.xy, s.spot.zw, corner);\n"
"  }\n"
"  o.position = float4(p / eye.size * float2(2, -2) + float2(-1, 1), 0, 1); return o;\n"
"}\n"
"static float box(float2 at, float2 reach, float radius) { float r = min(radius, min(reach.x, reach.y)); float2 q = abs(at) - reach + r; return min(max(q.x, q.y), 0.) + length(max(q, 0.)) - r; }\n"
"fragment float4 paint(Dot d [[stage_in]], texture2d<float> sheet [[texture(0)]]) {\n"
"  constexpr sampler s(filter::linear, mip_filter::linear);\n"
"  if (d.form.x == 0) return float4(sheet.sample(s, d.spot).rgb, 1) * saturate(.5 - box(d.at, d.reach, d.form.y));\n"
"  if (d.form.x == 1) return d.tint * sheet.sample(s, d.spot).r * (d.form.z > 0 ? saturate((d.reach.x - d.at.x) / d.form.z) : 1);\n"
"  if (d.form.x == 2) return d.tint * saturate(.5 + d.form.z / 2 - abs(box(d.at, d.reach, d.form.y) - d.form.z / 2));\n"
"  if (d.form.x == 3) return d.tint * saturate(.5 - box(d.at, d.reach, d.form.y));\n"
"  return d.tint * saturate(.5 + d.form.y / 2 - length(float2(max(abs(d.at.x) - d.reach.x, 0.), d.at.y)));\n"
"}\n";

static id<MTLRenderPipelineState> pipeline(void) {
    static id<MTLRenderPipelineState> state;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSError *why;
        id<MTLLibrary> library = [chip() newLibraryWithSource:kShaders options:nil error:&why];
        MTLRenderPipelineDescriptor *d = [MTLRenderPipelineDescriptor new];
        d.vertexFunction = [library newFunctionWithName:@"place"];
        d.fragmentFunction = [library newFunctionWithName:@"paint"];
        MTLRenderPipelineColorAttachmentDescriptor *c = d.colorAttachments[0];
        c.pixelFormat = MTLPixelFormatBGRA8Unorm;
        c.blendingEnabled = YES;
        c.sourceRGBBlendFactor = c.sourceAlphaBlendFactor = MTLBlendFactorOne;
        c.destinationRGBBlendFactor = c.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        state = library ? [chip() newRenderPipelineStateWithDescriptor:d error:&why] : nil;
        if (!state) note([@"the canvas cannot be drawn: " stringByAppendingString:why.localizedDescription ?: @"?"]);
    });
    return state;
}

typedef struct { Shape *all; size_t count, room; } Shapes;

static void add(Shapes *s, Shape one) {
    if (s->count == s->room) s->all = realloc(s->all, (s->room = MAX(256u, s->room * 2)) * sizeof(Shape));
    s->all[s->count++] = one;
}

enum { kInFlight = 3 };

@implementation EaselDrawing {
    EaselPictures *_pictures;
    EaselWords *_words;
    Shapes _below, _above, _text, _shown;
    __unsafe_unretained EaselSheet **_of;  // The sheet of each picture in `_shown`.
    size_t _ofRoom;
    Wanted *_wanted;
    size_t _wantedRoom;
    id<MTLBuffer> _buffers[kInFlight];
    int _turn;
    dispatch_semaphore_t _free;
}

- (instancetype)initWithPictures:(EaselPictures *)pictures {
    self = [super init];
    _pictures = pictures;
    _words = [EaselWords new];
    _free = dispatch_semaphore_create(kInFlight);
    return self;
}

- (void)dealloc {
    free(_below.all);
    free(_above.all);
    free(_text.all);
    free(_shown.all);
    free((void *)_of);
    for (size_t i = 0; i < _wantedRoom; i++) { _wanted[i].picture = nil; _wanted[i].name = nil; }
    free(_wanted);
}

static double size_of(Font f, double zoom) {
    double size = MIN(f.most, f.room * zoom * f.share);
    return size < kSmallestText ? 0 : size;
}

// Writes at a baseline and fades out what does not fit. Returns the width it took.
- (double)write:(NSString *)text x:(double)x y:(double)y room:(double)room size:(double)size scale:(double)scale weight:(int)weight color:(simd_float4)color {
    Word w;
    double drawn;
    if (![_words word:text size:size scale:scale weight:weight into:&w drawn:&drawn]) return 0;
    double by = size / drawn, full = w.width * by, width = MIN(room, full), share = width / full;
    add(&_text, (Shape){{x, y - size, width, w.height * by}, {w.u0, w.v0, w.u0 + (w.u1 - w.u0) * share, w.v1}, color, {kWord, 0, full > room ? size * 1.5 : 0, 0}});
    return width;
}

// Two parts after each other on one line.
- (void)line:(NSString *)text then:(NSString *)more x:(double)x y:(double)y room:(double)room size:(double)size scale:(double)scale weight:(int)weight color:(simd_float4)color more:(simd_float4)moreColor {
    if (room < size * 3) return;
    double used = [self write:text x:x y:y room:room size:size scale:scale weight:weight color:color] + size * 0.8;
    if (more && room - used >= size * 3) [self write:more x:x + used y:y room:room - used size:size scale:scale weight:400 color:moreColor];
}

static bool touches(CGRect r, CGSize view) { return r.origin.x < view.width && r.origin.y < view.height && r.origin.x + r.size.width > 0 && r.origin.y + r.size.height > 0; }

- (Piece *)pieceFor:(EaselDesign *)d needed:(double)needed far:(double)far wanted:(size_t *)n frame:(uint64_t)frame {
    EaselPicture *p = d->picture;
    int level = MIN(level_for(needed), kLevels - (d->sharp ? 1 : 2));
    Piece *best = &p->pieces[level];
    if (best->sheet && best->version == d->version) return best;
    if (level > 0 && p->asked[level] != d->version) {
        if (*n == _wantedRoom) {
            size_t room = MAX(64u, _wantedRoom * 2);
            Wanted *more = calloc(room, sizeof *more);
            for (size_t i = 0; i < _wantedRoom; i++) { more[i] = _wanted[i]; _wanted[i].picture = nil; _wanted[i].name = nil; }
            free(_wanted);
            _wanted = more;
            _wantedRoom = room;
        }
        _wanted[(*n)++] = (Wanted){p, d->name, d->version, far, level};
    }
    Piece *old = best->sheet ? best : NULL;
    for (int away = 1; away < kLevels; away++) for (int side = 1; side >= -1; side -= 2) {
        int at = level + away * side;
        if (at < 0 || at >= kLevels || !p->pieces[at].sheet) continue;
        if (p->pieces[at].version == d->version) return &p->pieces[at];
        old = old ?: &p->pieces[at];
    }
    return old;  // An older picture, while the new one is on its way.
}

- (bool)draw:(EaselScene *)scene camera:(Camera)view look:(Look)look into:(id<MTLTexture>)texture with:(id<MTLCommandBuffer>)commands {
    const double scale = look.scale, z = view.zoom * scale;
    // From here on everything is in pixels of the screen.
    const Camera c = {view.x * scale, view.y * scale, z};
    const CGSize size = look.size;
    #define ON_SCREEN(r) CGRectMake((r).origin.x * z + c.x, (r).origin.y * z + c.y, (r).size.width * z, (r).size.height * z)
    #define RING(r, radius, wide, color) (Shape){{(r).origin.x, (r).origin.y, (r).size.width, (r).size.height}, {0}, color, {kRing, radius, wide, 0}}
    _below.count = _above.count = _text.count = _shown.count = 0;
    [_words startFrame:look.now];

    for (int i = 0; i < scene->_boxCount; i++) if (touches(ON_SCREEN(scene->_boxes[i].rect), size)) add(&_below, RING(scene->_boxes[i].rect, kBoxRadius, scale, kEdge));
    for (int i = 0; i < scene->_arrowCount; i++) [self arrow:&scene->_arrows[i] camera:c size:size scale:scale];

    os_unfair_lock_lock(&g_pictures);
    for (EaselSheet *s in _pictures.sheets) s->count = 0;
    size_t wanted = 0;
    const double middleX = size.width / 2, middleY = size.height / 2;
    if (_ofRoom < scene->designs.count) _of = (__unsafe_unretained EaselSheet **)realloc((void *)_of, (_ofRoom = scene->designs.count) * sizeof(void *));
    for (EaselDesign *d in scene->designs) {
        const CGRect r = d->rect, at = ON_SCREEN(r);
        const double head = kLabel * d->unit * z;
        if (!touches(CGRectMake(at.origin.x, at.origin.y - head, at.size.width, at.size.height + head), size)) continue;
        Piece *piece = d->version ? [self pieceFor:d needed:z far:hypot(at.origin.x + at.size.width / 2 - middleX, at.origin.y + at.size.height / 2 - middleY) wanted:&wanted frame:look.frame] : NULL;
        if (piece) {
            // The layout may not know the picture's height yet, so it keeps its own shape and is cut off below.
            double full = r.size.width * piece->ratio, high = MIN(full, r.size.height);
            piece->sheet->usedAt = look.frame;
            piece->sheet->count++;
            _of[_shown.count] = piece->sheet;
            add(&_shown, (Shape){{r.origin.x, r.origin.y, r.size.width, high}, {piece->u0, piece->v0, piece->u1, piece->v0 + (piece->v1 - piece->v0) * high / full}, {0}, {kPicture, kRadius, 0, 0}});
        }
        // A screen that has the canvas's own colour would have no edge. Components do better without.
        if (piece ? !d->made : at.size.width > 6 * scale) add(&_above, RING(r, kRadius, scale, kEdge));
        const bool chosen = scene->focused && [d->name isEqualToString:scene->focused];
        if (chosen) add(&_above, RING(CGRectInset(r, -kRingRoom / view.zoom, -kRingRoom / view.zoom), kRadius + kRingRoom / view.zoom, 2 * scale, kAccent));
        __block double room = at.size.width;
        // Above the corner, where a design in use cannot cover it. As big at any zoom, so what was said where can be seen from far away.
        static const simd_float4 kMarks[] = {{0.647f, 0.647f, 0.69f, 1}, {0.039f, 0.518f, 1, 1}, {0.941f, 0.627f, 0.294f, 1}, {0.749f, 0.353f, 0.949f, 1}}, kNews = {0.373f, 0.824f, 0.498f, 1};
        const double round = MIN(kMark * scale, MAX(2.5 * scale, at.size.width / 5));
        void (^dot)(simd_float4) = ^(simd_float4 color) {
            add(&self->_above, (Shape){{at.origin.x + room - round * 2, at.origin.y - (kRingRoom + 2) * scale - round * 2, round * 2, round * 2}, {0}, color, {kFill, round, 0, 0}});
            room -= round * 3;
        };
        if (d->mark >= 0) dot(kMarks[MIN(d->mark, 3)]);
        if (d->news) dot(kNews);
        const double label = scene->labels ? size_of(kLabelFont, view.zoom * d->unit) * scale : 0;
        if (!label) continue;
        [self line:d->label then:d->note x:at.origin.x y:at.origin.y - label * 0.7 room:room size:label scale:scale weight:400 color:chosen ? kAccent : kQuiet more:kWarning];
        if (d->problem && !piece) [self line:d->problem then:nil x:at.origin.x + 12 * z y:at.origin.y + label * 2 room:at.size.width - 24 * z size:label scale:scale weight:400 color:kWarning more:kWarning];
    }
    if (scene->labels) [self titlesOf:scene camera:c zoom:view.zoom size:size scale:scale];

    // One buffer for all: what lies below, the pictures sheet by sheet, what lies above, and the words.
    size_t total = _below.count + _shown.count + _above.count + _text.count, from = _below.count;
    dispatch_semaphore_wait(_free, DISPATCH_TIME_FOREVER);
    _turn = (_turn + 1) % kInFlight;
    if (_buffers[_turn].length < total * sizeof(Shape) || !_buffers[_turn]) _buffers[_turn] = [chip() newBufferWithLength:MAX(4096u, total * 3 / 2) * sizeof(Shape) options:MTLResourceCPUCacheModeWriteCombined];
    id<MTLBuffer> buffer = _buffers[_turn];
    Shape *out = buffer.contents;
    memcpy(out, _below.all, _below.count * sizeof(Shape));
    NSMutableArray<EaselSheet *> *drawn = [NSMutableArray new];
    for (EaselSheet *s in _pictures.sheets) if (s->count) { s->first = (uint32_t)from; from += s->count; s->count = 0; [drawn addObject:s]; }
    for (size_t i = 0; i < _shown.count; i++) out[_of[i]->first + _of[i]->count++] = _shown.all[i];
    memcpy(out + from, _above.all, _above.count * sizeof(Shape));
    memcpy(out + from + _above.count, _text.all, _text.count * sizeof(Shape));

    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor new];
    pass.colorAttachments[0].texture = texture;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].clearColor = self.ground;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    id<MTLRenderCommandEncoder> e = [commands renderCommandEncoderWithDescriptor:pass];
    [e setRenderPipelineState:pipeline()];
    struct { simd_float4 camera; simd_float2 size; float still, scale; } eye = {{(float)c.x, (float)c.y, (float)z, 0}, {(float)size.width, (float)size.height}, look.still, (float)scale};
    [e setVertexBytes:&eye length:sizeof eye atIndex:1];
    [e setVertexBuffer:buffer offset:0 atIndex:0];
    void (^part)(size_t, size_t, id<MTLTexture>) = ^(size_t first, size_t count, id<MTLTexture> with) {
        if (!count) return;
        [e setFragmentTexture:with atIndex:0];
        [e drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:count baseInstance:first];
    };
    part(0, _below.count, _words.texture);
    for (EaselSheet *s in drawn) part(s->first, s->count, s->texture);
    part(from, _above.count, _words.texture);
    part(from + _above.count, _text.count, _words.texture);
    [e endEncoding];
    dispatch_semaphore_t free = _free;
    [commands addCompletedHandler:^(id<MTLCommandBuffer> b) { dispatch_semaphore_signal(free); }];

    if (wanted) [_pictures load:_wanted count:wanted moving:look.moving now:look.now];
    if (!look.now) [_pictures trim:look.moving ? kKeepMoving : kKeepResting frame:look.frame];
    os_unfair_lock_unlock(&g_pictures);
    return _words.isWaiting || (look.now && wanted);
}

- (void)arrow:(const Arrow *)a camera:(Camera)c size:(CGSize)size scale:(double)scale {
    const double wide = MAX(scale, kArrowWidth * c.zoom * a->unit);
    CGPoint low = a->points[0], high = low;
    for (int i = 1; i < a->count; i++) { low.x = MIN(low.x, a->points[i].x); low.y = MIN(low.y, a->points[i].y); high.x = MAX(high.x, a->points[i].x); high.y = MAX(high.y, a->points[i].y); }
    const double room = kArrowHead * a->unit;
    if (a->count < 2 || !touches(CGRectMake((low.x - room) * c.zoom + c.x, (low.y - room) * c.zoom + c.y, (high.x - low.x + room * 2) * c.zoom, (high.y - low.y + room * 2) * c.zoom), size)) return;
    #define STROKE(p, q) add(&_below, (Shape){{(p).x, (p).y, (q).x, (q).y}, {0}, kLink, {kLine, wide, 0, 0}})
    for (int i = 1; i < a->count; i++) STROKE(a->points[i - 1], a->points[i]);
    const CGPoint last = a->points[a->count - 1], before = a->points[a->count - 2];
    const double angle = atan2(last.y - before.y, last.x - before.x), head = MAX(6 * scale / c.zoom, room);
    for (int side = -1; side <= 1; side += 2) STROKE(last, ((CGPoint){last.x - cos(angle + side * 0.6) * head, last.y - sin(angle + side * 0.6) * head}));

    const double text = size_of(kLinkFont, c.zoom / scale * a->unit) * scale;
    Word w;
    double drawn;
    if (!a->text || !text || ![_words word:a->text size:text scale:scale weight:kLinkFont.weight into:&w drawn:&drawn]) return;
    const double x = a->at.x * c.zoom + c.x, y = a->at.y * c.zoom + c.y, width = MIN(a->room * c.zoom, w.width * text / drawn);
    const MTLClearColor g = self.ground;
    // Above the arrow. Where it runs up or down the words stand on it, with the ground behind them.
    if (!a->level) add(&_below, (Shape){{x - width / 2 - text / 2, y - text, width + text, text * 2}, {0}, {g.red, g.green, g.blue, 1}, {kFill, 0, 0, 0}});
    [self write:a->text x:x - width / 2 y:a->level ? y - wide / 2 - text * 0.55 : y + text * 0.35 room:width + 1 size:text scale:scale weight:kLinkFont.weight color:kInk];
}

- (void)titlesOf:(EaselScene *)scene camera:(Camera)c zoom:(double)zoom size:(CGSize)size scale:(double)scale {
    const double z = c.zoom, far = kFarText * scale;
    #define NEAR(r) touches(CGRectMake((r).origin.x, (r).origin.y - far * 2, (r).size.width, (r).size.height + far * 2), size)
    for (int i = 0; i < scene->_boxCount; i++) {
        const Box *b = &scene->_boxes[i];
        const CGRect at = ON_SCREEN(b->rect);
        const double title = size_of(kTitleFont, zoom * b->unit) * scale;
        if (!NEAR(at)) continue;
        // Too far out for its own title, and nobody else names it: above the box, while there is room between the boxes.
        if (!title) {
            if (!scene->_groupCount && at.size.width >= kFarWidth * scale && kBoxGap * z * scene->_largest >= far * kFarRoom) [self line:b->title then:nil x:at.origin.x y:at.origin.y - 4 * scale room:at.size.width size:far scale:scale weight:600 color:kInk more:kInk];
            continue;
        }
        const double inset = kBoxPadding * z * b->unit;
        [self line:b->title then:b->note x:at.origin.x + inset y:at.origin.y + kBoxTitle * z * b->unit * 0.66 room:at.size.width - inset * 2 size:title scale:scale weight:kTitleFont.weight color:kInk more:kQuiet];
    }
    const double group = size_of(kGroupFont, zoom) * scale;
    for (int i = 0; i < scene->_groupCount; i++) {
        const Box *g = &scene->_groups[i];
        const CGRect at = ON_SCREEN(g->rect);
        if (!NEAR(at)) continue;
        if (group) [self line:g->title then:nil x:at.origin.x y:at.origin.y + kGroupTitle * z * 0.7 room:MAX(at.size.width, 240 * scale) size:group scale:scale weight:kGroupFont.weight color:kInk more:kInk];
        else if (at.size.width >= kFarWidth * scale) [self line:g->title then:nil x:at.origin.x y:at.origin.y - 4 * scale room:at.size.width size:far scale:scale weight:600 color:kInk more:kInk];
    }
}
@end

CGImageRef copy_scene_image(EaselScene *scene, EaselPictures *pictures, Camera camera, CGSize size, double scale, NSColor *ground) {
    size_t w = (size_t)(size.width * scale), h = (size_t)(size.height * scale);
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm width:w height:h mipmapped:NO];
    d.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    id<MTLTexture> texture = [chip() newTextureWithDescriptor:d];
    EaselDrawing *drawing = [[EaselDrawing alloc] initWithPictures:pictures];
    NSColor *g = [ground colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
    drawing.ground = MTLClearColorMake(g.redComponent, g.greenComponent, g.blueComponent, 1);
    [pictures waitForSmall];
    // The first round finds out which sharper pictures it takes, and waits for them.
    for (int round = 1; round <= 3; round++) {
        id<MTLCommandBuffer> c = [chip_queue() commandBuffer];
        bool again = [drawing draw:scene camera:camera look:(Look){{w, h}, scale, false, true, true, (uint64_t)round} into:texture with:c];
        [c commit];
        [c waitUntilCompleted];
        if (!again) break;
    }
    NSMutableData *px = [NSMutableData dataWithLength:w * h * 4];
    [texture getBytes:px.mutableBytes bytesPerRow:w * 4 fromRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(px.mutableBytes, w, h, 8, w * 4, space, (CGBitmapInfo)kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
    CGImageRef image = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    CGColorSpaceRelease(space);
    return image;
}
