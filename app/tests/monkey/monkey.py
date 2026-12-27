#!/usr/bin/env python3
"""A person who does random things in Easel, beside an agent that works all the time. After each act everything that has to be true is checked.
monkey.sh starts it: monkey.py <project id> <project folder> <seed> <acts>. It ends with 1 when anything was wrong."""
import json, os, random, re, subprocess, sys, threading, time, urllib.request
ID, FOLDER, SEED, ACTS = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
HOME = os.path.expanduser('~'); HERE = os.path.abspath(os.path.dirname(__file__) + '/../../..'); DIR = os.environ['DRIVE_DIR']; PORT = os.environ['EASEL_PORT']
EASEL = HERE + '/build/easel'; LOG = DIR + '/err.log'; SLUG = os.path.basename(FOLDER)
rnd = random.Random(SEED)
W, H = 1512, 949
trouble, slow, notes = [], {}, []
t0 = time.time()
history = []; last_act = ['']

def say(*a): print(f'{time.time()-t0:6.1f}', *a, flush=True)
def bad(what):
    trouble.append(what); say('!!', what, '| after:', ' > '.join(history[-5:]))
def took(what, ms): slow.setdefault(what, []).append(ms)

class Frozen(Exception): pass
pos = 0
def lines():
    global pos
    with open(LOG, errors='replace') as f:
        f.seek(pos); text = f.read()
        cut = text.rfind('\n') + 1
        pos += len(text[:cut].encode('utf8', 'replace')) if cut else 0
        return text[:cut].split('\n')[:-1]
def send(line):
    fd = os.open(DIR + '/pipe', os.O_WRONLY | os.O_NONBLOCK); os.write(fd, (line + '\n').encode()); os.close(fd)
seen = []
def ask(line, start, patience=12):
    lines(); send(line); end = time.time() + patience
    while time.time() < end:
        for l in lines():
            if l.startswith(start): return l[len(start):]
        time.sleep(.003)
    raise Frozen(line[:80])
count = 0
def js(code, patience=12):
    global count; count += 1; tag = f'#{count}#'
    out = ask(f"js (()=>{{try{{return '{tag}'+JSON.stringify({code})}}catch(e){{return '{tag}\"ERR '+e.message.replaceAll('\"','')+'\"'}}}})()", f'js {tag}', patience)
    return json.loads(out) if out and out != 'undefined' else None
def until(code, patience, step=.01):
    end = time.time() + patience; began = time.time()
    while time.time() < end:
        v = js(code)
        if v: return v, (time.time() - began) * 1000
        time.sleep(step)
    return None, (time.time() - began) * 1000

def request(project):
    p = os.environ['EASEL_DIR'] + '/open'; open(p + '.new', 'w').write(project); os.replace(p + '.new', p)

def dump():
    return json.dumps([js("[document.documentElement.hasAttribute('data-moving'),document.querySelector('.world')?.style.display+' '+(document.querySelector('.turn')?.style.transform),[...document.querySelectorAll('iframe')].map(f=>f.id),document.querySelector('.comment textarea')?.placeholder,document.querySelector('.status')?.innerText,window.__m?.log]"), ask('under', 'under '), [l.strip() for l in open(LOG, errors='replace') if l.startswith('hit ')][-9:]])

def api(path, body=None):
    r = urllib.request.Request(f'http://127.0.0.1:{PORT}/api/projects/{ID}/{path}', None if body is None else json.dumps(body).encode(), {'content-type': 'application/json'})
    return json.load(urllib.request.urlopen(r, timeout=10))

# Where the next click lands, in the page and in the design.
HEARD = "(()=>{window.__c=[];const f=document.getElementById('frame-%s');const on=(w,n)=>{if(w.__h)return;w.__h=1;for(const t of ['pointerdown','mousedown','mouseup','click'])w.addEventListener(t,e=>window.__c.push(n+' '+t+' '+(e.target.tagName??'')+(e.defaultPrevented?' prevented':'')),true)};on(window,'page');if(f){on(f.contentWindow,'design');__c.push('pointer '+f.style.pointerEvents)}return 1})()"
INSTALL = "(window.__m??=(()=>{const m={errors:[],gap:0};let last=performance.now();setInterval(()=>{const t=performance.now();m.gap=Math.max(m.gap,t-last-8);last=t},8);addEventListener('error',e=>m.errors.push(String(e.message)));addEventListener('unhandledrejection',e=>m.errors.push('rejected '+e.reason));const c=console.error;console.error=(...a)=>{m.errors.push('console '+a.map(String).join(' ').slice(0,200));c(...a)};m.log=[];const t0=performance.now(),L=x=>{m.log.push(Math.round(performance.now()-t0)+' '+x);if(m.log.length>14)m.log.shift()};const sh=window.easelShow;window.easelShow=(...a)=>{L('show '+a[0].slice(0,7));return sh(...a)};let r=window.easelRested;Object.defineProperty(window,'easelRested',{configurable:true,get:()=>r&&((a)=>{L('rested '+a.turn);return r(a)}),set:f=>{L('handler');r=f}});const h=window.webkit.messageHandlers.easel,pm=h.postMessage.bind(h);try{h.postMessage=x=>{if(x.type==='scene'||x.type==='claim')L(x.type+' '+(x.project??x.boxes.length).toString().slice(0,7));return pm(x)}}catch{}return m})(),1)"
DEEP = "(()=>{const d=e=>e?.shadowRoot?.activeElement?d(e.shadowRoot.activeElement):e;const a=d(document.activeElement);return a?.tagName==='IFRAME'?a.id:a?.closest?.('.new')?'bar':a?.closest?.('.edit')?'edit':a?.closest?.('[data-annotation-popup]')?'popup':a?.tagName})()"

# ---- the agent
stop = False
def easel(*a, timeout=60):
    return subprocess.run([EASEL, *a, '-p', SLUG], cwd=os.path.dirname(os.path.dirname(FOLDER)), capture_output=True, text=True, timeout=timeout, env={**os.environ, 'CLAUDECODE': '1'})
got = []
def listener():
    while not stop:
        try: r = subprocess.run([EASEL, 'wait', '-p', SLUG], cwd=os.path.dirname(os.path.dirname(FOLDER)), capture_output=True, text=True, timeout=20, env={**os.environ, 'CLAUDECODE': '1'})
        except subprocess.TimeoutExpired: continue
        got.append(r.stdout)
        time.sleep(random.random() * 3)
FRAMES = ['plain', 'grabs', 'dialog', 'list', 'ticks', 'crash', 'heavy', 'tall']
version = {f: 0 for f in FRAMES}
def worker():
    a = random.Random(SEED + 1)
    while not stop:
        time.sleep(a.random() * 5)
        try:
            what = a.choice(['save', 'save', 'save', 'shot', 'reply', 'done', 'add'])
            if what == 'save':
                f = a.choice(FRAMES); p = f'{FOLDER}/{f}.tsx'; version[f] += 1
                text = re.sub(r'(<h2 id="title">)[^<]*', rf'\g<1>v{version[f]}', open(p).read()); open(p, 'w').write(text)
            elif what == 'shot': easel('shot', a.choice(FRAMES))
            elif what in ('reply', 'done'):
                mine = [c for c in api('comments?all') if c['state'] == 'taken']
                if mine:
                    c = a.choice(mine); easel(what, str(c['n']), 'Which of the two?' if what == 'reply' else 'Did it')
            elif what == 'add':
                name = f'extra{a.randint(1, 3)}'
                if os.path.exists(f'{FOLDER}/{name}.tsx'): easel('rm', name)
                else:
                    open(f'{FOLDER}/{name}.tsx', 'w').write('export default function X() { return <div style={{ padding: 24, height: 200 }}><h2 id="title">extra</h2></div>; }\n'); easel('add', name, '--section', 'Two')
        except Exception as e: notes.append(f'agent: {type(e).__name__} {str(e)[:120]}')

# ---- the person
class Person:
    chosen = None; folded = False; draft = {}; serial = 0; pointing = False; thread = None; auto = False
    def where(self, name):
        out = ask(f'where {name}', f'where {name} ')
        if out == 'none': return None
        x, y, w, h, ring = out.split(); return float(x), float(y), float(w), float(h), ring == '1'
    def free(self, x, y):
        """Whether nothing of the page's own lies there."""
        return 60 < y < H - 12 and 12 < x < W - 12 and js(f"![...document.querySelectorAll('.comment,[data-claims]'),...(document.querySelector('agentation-toolbar')?.shadowRoot?.querySelectorAll('[class*=toolbarContainer],[data-annotation-popup],[data-annotation-marker]')??[])].some(e=>{{const b=e.getBoundingClientRect();return {x}>=b.x-2&&{x}<=b.right+2&&{y}>=b.y-2&&{y}<=b.bottom+2}})")
    def spot(self, name):
        p = self.where(name)
        if not p: return None
        x, y, w, h, _ = p
        for _ in range(8):
            px, py = x + (rnd.random() - .5) * w * .5, y + (rnd.random() - .1) * h * .4
            if self.free(px, py): return px, py
    def show_all(self): send('choose Show Everything'); time.sleep(.7)

    def click(self):
        name = rnd.choice(FRAMES)
        there = self.where(name); s = self.spot(name)
        if not s: self.show_all(); there = self.where(name); s = self.spot(name)
        if not s: return 'click (nothing free)'
        was = js(f"document.getElementById('frame-{name}')?.className?.includes('drawn')??false")
        js(HEARD % name); began = time.time(); send(f'click {s[0]:.0f} {s[1]:.0f}')
        if self.pointing: time.sleep(.5); send('key  53'); time.sleep(.3); self.pointing = js("!document.querySelector('agentation-toolbar').shadowRoot.querySelector('[class*=collapsed]')"); return f'click {name} while pointing'
        end = time.time() + 2; ring = False
        while time.time() < end and not ring: p = self.where(name); ring = p and p[4]
        took('click to outline', (time.time() - began) * 1000)
        # The agent adds and removes designs meanwhile, and then this one lay elsewhere by the time of the click.
        if not ring and (self.where(name) or [0])[:2] != there[:2]: return f'click {name}, which had just moved'
        if not ring: bad(f'{name} was clicked at {s} and did not get the outline: {self.where(name)} {js("[window.__c,document.elementFromPoint(%d,%d)?.id]" % s)} {dump()}'); return f'click {name}'
        self.chosen = name; self.thread = None
        moved = self.where(name)
        v, _ = until(f"document.getElementById('frame-{name}')?.className?.includes('drawn')??false", 8)
        if not v: bad(f'{name} never became live')
        elif not was: took('click to live', (time.time() - began) * 1000)
        return f'click {name}'

    def bar(self):
        return js("document.querySelector('.comment')&&getComputedStyle(document.querySelector('.comment')).visibility!=='hidden'?(document.querySelector('.comment.folded')?'folded':'open'):'none'")
    def type(self):
        if self.bar() != 'open' or not self.chosen: return 'type (no bar)'
        time.sleep(.15); at = js(DEEP)
        if at != 'bar':
            b = js("(()=>{const b=document.querySelector('.comment .new textarea').getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()"); send(f'click {b[0]:.0f} {b[1]:.0f}'); time.sleep(.25)
            at = js(DEEP)
            if at != 'bar': bad(f'the comment field was clicked but the keyboard is at {at}'); return 'type'
        before = js("document.querySelector('.comment .new textarea').value"); self.serial += 1; word = f'w{self.serial}x{"abcdefgh"[:rnd.randint(2, 8)]}'
        began = time.time(); send('type ' + word); v, _ = until(f"document.querySelector('.comment .new textarea')?.value.toLowerCase().replace({json.dumps(word.lower())},'')==={json.dumps(before.lower())}", 4)
        took('typing a word', (time.time() - began) * 1000)
        if not v: bad(f'typed {word!r} after {before!r}, the field has {js("document.querySelector(\'.comment .new textarea\')?.value")!r}, keyboard at {js(DEEP)}')
        return 'type'
    def enter(self):
        if self.bar() != 'open' or js(DEEP) != 'bar': return 'enter (not in bar)'
        text = js("document.querySelector('.comment .new textarea').value").strip()
        if not text: return 'enter (empty)'
        answering = js("!!document.querySelector('.comment li.open')")
        began = time.time(); send('key  36'); end = time.time() + 4; ok = False
        while time.time() < end and not ok:
            ok = any(any(r['text'] == text for r in c['replies']) if answering else c['text'] == text for c in api('comments?all')); time.sleep(.02)
        took('sending', (time.time() - began) * 1000)
        if not ok: bad(f'{text!r} was sent and the server does not have it'); return 'enter'
        v, _ = until("document.querySelector('.comment .new textarea')?.value===''", 3)
        if not v: bad('the field still has what was sent')
        if not answering:
            v, _ = until(f"[...document.querySelectorAll('.comment .row span > span')].some(e=>e.innerText==={json.dumps(text)})", 3)
            if not v: bad(f'{text!r} was sent and is not in the list')
        return 'enter'
    def open_thread(self):
        if self.bar() != 'open': return 'thread (no bar)'
        b = js("(()=>{const r=[...document.querySelectorAll('.comment .row')].filter(e=>{const b=e.getBoundingClientRect(),l=e.closest('ul').getBoundingClientRect();return b.top>=l.top-1&&b.bottom<=l.bottom+1});if(!r.length)return null;const e=r[Math.floor(Math.random()*r.length)],b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+14,e.getAttribute('aria-expanded')]})()")
        if not b: return 'thread (none)'
        js(HEARD % ''); send(f'click {b[0]:.0f} {b[1]:.0f}'); v, _ = until("document.querySelectorAll('.comment li.open').length===" + ('0' if b[2] == 'true' else '1'), 2)
        if not v: bad(f'a comment was clicked at {b} and did not open or close: {js("[window.__c,document.querySelector(\'.comment\')?.style.cssText]")} {dump()}')
        return 'thread'
    def edit(self):
        if self.bar() != 'open': return 'edit (no bar)'
        b = js("(()=>{const e=document.querySelector('.comment .thread button');if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()")
        if not b: return 'edit (no thread)'
        js(HEARD % ''); on = js(f"document.elementFromPoint({b[0]},{b[1]})?.innerText"); send(f'click {b[0]:.0f} {b[1]:.0f}'); v, _ = until("!!document.querySelector('.comment .edit textarea')", 2)
        if not v: bad(f'Edit did nothing: at {b} was {on!r}, {js("window.__c")} {dump()}'); return 'edit'
        time.sleep(.1); self.serial += 1; word = f'e{self.serial}'; before = js("document.querySelector('.comment .edit textarea').value"); send('type ' + word)
        v, _ = until(f"document.querySelector('.comment .edit textarea')?.value.toLowerCase()==={json.dumps((before + word).lower())}", 3)
        if not v: bad(f'changing a comment: typed {word}, has {js("document.querySelector(\'.comment .edit textarea\')?.value")!r}, keyboard at {js(DEEP)}')
        if rnd.random() < .3: send('key  53'); time.sleep(.2); return 'edit, cancelled'
        send('key  36'); end = time.time() + 3; ok = False
        while time.time() < end and not ok: ok = any(c['text'].lower() == (before + word).strip().lower() for c in api('comments?all')); time.sleep(.03)
        if not ok and v: bad(f'the changed comment {before + word!r} did not reach the server')
        return 'edit'
    def fold(self):
        state = self.bar()
        if state == 'none': return 'fold (no bar)'
        sel = '.comment.folded button' if state == 'folded' else '.comment .fold'
        inner = js("!!document.querySelector('.comment li.open')")
        b = js(f"(()=>{{const b=document.querySelector('{sel}').getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2,getComputedStyle(document.querySelector('.comment')).visibility]}})()")
        if b[2] == 'hidden': return 'fold (its design is out of sight)'
        if b[1] < 56: bad(f'the bar is under the title bar, at {b}'); return 'fold'
        send(f'click {b[0]:.0f} {b[1]:.0f}'); time.sleep(.3)
        now = self.bar()
        if not inner and now == state: bad(f'the bar was {state} and still is after its button')
        if now == 'folded' and rnd.random() < .7: return 'fold, ' + self.fold()
        return 'fold'
    def escape(self): send('key  53'); time.sleep(.25); return 'escape'
    def nowhere(self):
        for _ in range(12):
            x, y = rnd.randint(30, W - 30), rnd.randint(80, H - 30)
            if self.free(x, y) and all(not p or abs(x - p[0]) > p[2] / 2 + 8 or y > p[1] + p[3] / 2 + 8 or y < p[1] - p[3] / 2 - 40 for p in [self.where(f) for f in FRAMES + ['extra1', 'extra2', 'extra3']]):
                if self.pointing: return 'nowhere (pointing)'
                send(f'click {x} {y}'); v, _ = until("!document.querySelector('.comment')", 2)
                if not v: bad(f'empty canvas at {x} {y} was clicked and a design is still chosen: {dump()}')
                self.chosen = None; return 'click empty'
        return 'nowhere (no room)'
    def use(self):
        """Clicks a button inside the live design, where a person would."""
        if self.pointing or self.chosen not in ('plain', 'heavy', 'dialog', 'crash'): return 'use (nothing to press)'
        # Where the button is, is asked of the page, which knows once it has followed the canvas.
        time.sleep(.3)
        p = js(f"(()=>{{const f=document.getElementById('frame-{self.chosen}');if(!f?.className.includes('drawn'))return null;const b=f.getBoundingClientRect(),z=b.width/f.offsetWidth,e=f.contentDocument.querySelector('button');if(!e)return null;const r=e.getBoundingClientRect();return [b.x+(r.x+r.width/2)*z,b.y+(r.y+r.height/2)*z,e.innerText,r.height*z]}})()")
        if not p or None in p or p[3] < 6 or not self.free(p[0], p[1]): return 'use (not reachable)'
        saved = dict(version); js(HEARD % self.chosen); send(f'click {p[0]:.0f} {p[1]:.0f}')
        if self.chosen in ('plain', 'heavy'):
            v, ms = until(f"(document.getElementById('frame-{self.chosen}')?.contentDocument?.querySelector('button')?.innerText??'')!=={json.dumps(p[2])}", 2)
            took('press in a design', ms)
            if not v and saved == version: bad(f'the button of {self.chosen} was pressed at {p} and nothing happened: {js("window.__c")} {dump()}')
        else: time.sleep(.3)
        return f'use {self.chosen}'
    def move(self):
        x, y = rnd.randint(200, W - 200), rnd.randint(150, H - 150); o = []; ms = 0; z = 0
        for _ in range(rnd.randint(1, 5)):
            k = rnd.choice('ppzwwf'); t = rnd.choice([60, 120, 200])
            if k == 'p': o += ['p', rnd.randint(-150, 150), rnd.randint(-100, 100), t]
            elif k == 'z': d = rnd.choice([-.5, -.25, .25, .5]); o += ['z', d, t]
            elif k == 'w': t = rnd.choice([60, 115, 150, 170, 190, 210]); o += ['w', t]
            else: o += ['p', rnd.choice([-80, 80]), 10, 60]; t = 60
            ms += t
        send(f'hand {x} {y} ' + ' '.join(map(str, o))); time.sleep(ms / 1000 + (.05 if rnd.random() < .5 else .5)); return 'move'
    def fit(self): self.show_all(); return 'show all'
    def point(self):
        send(f'click 1473 910'); time.sleep(.5); self.pointing = js("!document.querySelector('agentation-toolbar').shadowRoot.querySelector('[class*=collapsed]')")
        if not self.pointing: return 'pointing off'
        name = rnd.choice(['plain', 'grabs', 'heavy', 'ticks']); s = self.spot(name)
        if s:
            send(f'over {s[0]:.0f} {s[1]:.0f}'); send(f'over {s[0]+2:.0f} {s[1]:.0f}'); until(f"document.getElementById('frame-{name}')?.className?.includes('drawn')??false", 6); time.sleep(.15)
            js(HEARD % name); send(f'click {s[0]+2:.0f} {s[1]:.0f}'); v, _ = until("!!document.querySelector('agentation-toolbar').shadowRoot.querySelector('[data-annotation-popup] textarea')", 2)
            if not v: bad(f'pointing at {name}: no popup {js("[window.__c,document.getElementById(\'frame-%s\')?.className,document.getElementById(\'frame-%s\')?.style.pointerEvents]" % (name, name))} {dump()}')
            else:
                time.sleep(.2); self.serial += 1; word = f'p{self.serial}'; old = js("document.querySelector('agentation-toolbar').shadowRoot.querySelector('[data-annotation-popup] textarea').value"); send('type ' + word)
                v, _ = until(f"document.querySelector('agentation-toolbar').shadowRoot.querySelector('[data-annotation-popup] textarea')?.value.toLowerCase()==={json.dumps((old + word).lower())}", 3)
                if not v: bad(f'typed {word} into the popup on {name}, keyboard at {js(DEEP)}')
                send('key  36'); end = time.time() + 3; ok = False
                while time.time() < end and not ok: ok = any(c['text'].lower() == (old + word).lower() for c in api('comments?all')); time.sleep(.03)
                if not ok: bad(f'the note {old + word!r} on {name} did not reach the server')
        time.sleep(.3); send('click 1473 910'); time.sleep(.5); self.pointing = js("!document.querySelector('agentation-toolbar').shadowRoot.querySelector('[class*=collapsed]')")
        self.chosen = self.ringed(); return f'point at {name}'
    def leave(self):
        if len(OTHERS) == 0: return 'leave (no other)'
        request(rnd.choice(OTHERS)); time.sleep(rnd.choice([.3, 1.2])); request(ID)
        v, ms = until(f"location.pathname.includes('{ID}')&&!!document.querySelector('.world')", 8); took('coming back to a project', ms)
        if not v: bad('the project did not come back')
        self.chosen = None; time.sleep(.6); return 'other project and back'
    def tap(self, sel):
        """Clicks the middle of something on the page. False when it is not there."""
        b = js(f"(()=>{{const e=document.querySelector({json.dumps(sel)});if(!e||getComputedStyle(e.closest('.comment')??e).visibility==='hidden')return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]}})()")
        if b: send(f'click {b[0]:.0f} {b[1]:.0f}')
        return bool(b)
    def ringed(self):
        return next((f for f in FRAMES if (self.where(f) or [0] * 5)[4]), None)
    def pick(self):
        self.chosen = self.ringed()
        if self.pointing or self.bar() != 'open' or not self.chosen: return 'pick (no bar)'
        was = js("!!document.querySelector('.comment button.picked')")
        if not self.tap('.comment [aria-label="Pick this one"], .comment button.picked'): return 'pick (not offered)'
        v, ms = until(f"!!document.querySelector('.comment button.picked')!=={json.dumps(was)}", 3); took('picking', ms)
        if not v: bad(f'{self.chosen}: picking changed nothing')
        picked = [c['frame'] for c in api('comments?all') if c['pick']]
        if (self.chosen in picked) == was: bad(f'{self.chosen} was {"taken back" if was else "picked"} and the server has {picked}')
        for section in (['plain', 'grabs', 'dialog', 'list'], ['ticks', 'crash', 'heavy', 'tall', 'extra1', 'extra2', 'extra3']):
            if sum(f in section for f in picked) > 1: bad(f'two picked in one section: {picked}')
        return f'pick {self.chosen}'
    def compare(self):
        if self.pointing or self.bar() != 'open' or not self.chosen or not self.tap('.comment [aria-label^="Compare"]'): return 'compare (not offered)'
        v, _ = until("(document.querySelector('.status')?.innerText??'').includes('Click the design to compare')", 2)
        if not v: bad('asking for a comparison said nothing'); return 'compare'
        other = rnd.choice([f for f in FRAMES if f != self.chosen]); there = self.where(other); s = self.spot(other)
        if not s or rnd.random() < .2:
            self.escape()
            if 'Click the design to compare' in (js("document.querySelector('.status')?.innerText") or ''): bad(f'Escape did not end the comparison {dump()}')
            return 'compare, given up'
        send(f'click {s[0]:.0f} {s[1]:.0f}'); v, ms = until("document.querySelectorAll('.compare iframe').length===2", 4)
        if not v:
            if (self.where(other) or [0])[:2] == there[:2]: bad(f'{self.chosen} and {other} were not put beside each other {dump()}')
            else: self.escape()
            self.chosen = self.ringed(); return 'compare, missed'
        took('two beside each other', ms); time.sleep(rnd.choice([.1, .8]))
        if rnd.random() < .4:
            was = js("document.querySelector('.compare button').innerText"); self.tap('.compare button'); v, _ = until(f"document.querySelector('.compare button').innerText!=={json.dumps(was)}", 3)
            if not v: bad('picking in the comparison changed nothing')
        if rnd.random() < .5: send('key  53')
        else: self.tap('.compare section:last-child header button:last-child')
        v, _ = until("!document.querySelector('.compare')", 2)
        if not v: bad(f'the comparison did not close {dump()}')
        self.chosen = self.ringed(); return f'compare with {other}'
    def news(self):
        if self.pointing or not js("!!document.querySelector('.news')"): return 'news (none)'
        if rnd.random() < .7: self.tap('.news button'); time.sleep(.9); return 'news, next'
        self.tap('.news .seen'); v, _ = until("!document.querySelector('.news')", 1)
        # The agent may have saved another one by now.
        return 'news, seen' + ('' if v else ' and more')
    def search(self):
        if self.pointing: return 'search (pointing)'
        name = rnd.choice(FRAMES); send('choose Search…'); time.sleep(.3); found = ask(f'find {name}', 'found ', 5)
        if f'| {name} (' not in found: bad(f'{name} was not found: {found}'); send('find-does cancelOperation:'); return 'search'
        send('find-does insertNewline:'); end = time.time() + 4; v = False
        while time.time() < end and not v: v = self.ringed() == name; time.sleep(.02)
        if not v: bad(f'{name} was chosen in the search and did not come {dump()}')
        time.sleep(.5); self.chosen = name; self.thread = None; return f'search {name}'
    def send_held(self):
        """Sends what is held back, or some of it, or switches to sending at once and back. No agent may have had it before."""
        if self.pointing: return 'send (pointing)'
        held = [c['n'] for c in api('comments?all') if c['state'] == 'draft']
        if rnd.random() < .15:
            was = js("document.querySelector('.status input')?.checked")
            if was is None and not (self.tap('.status .held button') or self.tap('.status .head')): return 'switch (no list)'
            v, _ = until("!!document.querySelector('.status input')", 2); time.sleep(.06)
            if not v: bad('the list with the switch did not open'); return 'switch'
            was = js("document.querySelector('.status input').checked"); self.tap('.status input'); v, _ = until(f"document.querySelector('.status input')?.checked!=={json.dumps(was)}", 2)
            if not v: bad('the switch did nothing')
            self.auto = not was; send('key  53'); time.sleep(.2); return f'switch to {"at once" if self.auto else "held"}'
        if not held: return 'send (nothing held)'
        if any(c['n'] in held for c in api('comments')): bad('an agent can see what is held back')
        if not (self.tap('.comment button.held') if self.bar() == 'open' and rnd.random() < .5 else self.tap('.status .held .send')): return 'send (no button)'
        end = time.time() + 3; left = held
        while time.time() < end and left: left = [c['n'] for c in api('comments?all') if c['state'] == 'draft' and c['n'] in held]; time.sleep(.02)
        if left: bad(f'{left} of {held} were not sent')
        return f'send {len(held)}'
    def quiet(self): send('choose Pictures Only'); time.sleep(.4); n = js("document.querySelectorAll('iframe').length"); send('choose Pictures Only'); time.sleep(.2); return 'pictures only' + ('' if n == 0 else bad('Pictures Only left designs running') or '')
    def size(self): send(f'size {rnd.choice([1100, 1300, 1512])} {rnd.choice([760, 949])}'); time.sleep(.3); send('size 1512 949'); time.sleep(.5); return 'resize'
    def list(self):
        b = js("(()=>{const e=document.querySelector('.status .head');if(!e)return null;const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()")
        if not b or not api('comments?all'): return 'list (empty)'
        send(f'click {b[0]:.0f} {b[1]:.0f}'); v, _ = until("!!document.querySelector('.status .all')", 2)
        if not v: bad(f'the list of comments did not open: click at {b}, {dump()}'); return 'list'
        time.sleep(.06)  # Nobody clicks sooner in what has just opened.
        b = js("(()=>{const r=[...document.querySelectorAll('.status section button:not(:disabled)')].slice(0,6);if(!r.length)return null;const e=r[Math.floor(Math.random()*r.length)],b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2,e.innerText.slice(0,20)]})()")
        if not b: send('key  53'); return 'list'
        send(f'click {b[0]:.0f} {b[1]:.0f}'); time.sleep(.8); v, _ = until("!!document.querySelector('.comment')&&!document.querySelector('.status .all')", 2)
        if not v: bad(f'{b[2]!r} in the list was clicked at {b[:2]} and its design did not come: {dump()} {js("[...document.querySelectorAll(\'.status section button\')].map(e=>[e.innerText.slice(0,20),Math.round(e.getBoundingClientRect().y),e.disabled])")}')
        self.chosen = None
        for f in FRAMES:
            p = self.where(f)
            if p and p[4]: self.chosen = f
        return 'list, go'

OTHERS = [f[:-5] for f in os.listdir(os.environ['EASEL_DIR'] + '/projects') if f[:-5] != ID]
def check(p):
    beat = int(ask('beat', 'beat ')); took('longest the app was busy', beat)
    if beat > 700: bad(f'the app did not answer for {beat} ms')
    m = js(f"(()=>{{const fresh=!window.__m;{INSTALL};const m=window.__m,r=[m.errors.splice(0),Math.round(m.gap),fresh,document.querySelectorAll('iframe').length];m.gap=0;return r}})()")
    if isinstance(m, str): bad(m); return
    errors, gap, fresh, live = m
    took('longest the page was busy', gap)
    if gap > 300: say(f'.. page busy {gap} ms during', history[-1])
    for e in errors:
        if 'ResizeObserver' not in e: bad(f'the page said: {e}')
    if live > 3: bad(f'{live} designs run at once')

def main():
    say('seed', SEED)
    send('key-window'); send('cover'); send('hits'); time.sleep(.5); js(INSTALL); say('the page is', js('document.visibilityState')); send('choose Show Everything'); time.sleep(.8); ask('beat', 'beat ')
    send('click 89 620'); time.sleep(.2)
    if 'EaselList' in ask('under', 'under '): send('click 173 26'); time.sleep(.6); send('choose Show Everything'); time.sleep(.6)
    for t in (listener, worker): threading.Thread(target=t, daemon=True).start()
    p = Person(); acts = [(p.click, 8), (p.type, 7), (p.enter, 4), (p.open_thread, 3), (p.edit, 2), (p.fold, 1), (p.escape, 1), (p.nowhere, 2), (p.use, 5), (p.move, 6), (p.fit, 2), (p.point, 2), (p.leave, 1), (p.quiet, 1), (p.size, 1), (p.list, 2), (p.pick, 3), (p.compare, 3), (p.news, 2), (p.search, 2), (p.send_held, 5)]
    everything = [a for a, n in acts for _ in range(n)]
    try:
        for i in range(ACTS):
            act = rnd.choice(everything); last_act[0] = act.__name__; history.append(act() or '?'); check(p)
    except OSError as e:
        bad(f'THE APP IS GONE during {last_act[0]}: {e}')
        import shutil; shutil.copy(LOG, f'{DIR}/gone-{SEED}.log'); print(''.join(open(LOG, errors='replace').readlines()[-30:]))
    except Frozen as e:
        bad(f'FROZEN at {e}'); pid = subprocess.run(['pgrep', '-x', 'EaselTest'], capture_output=True, text=True).stdout.strip()
        if pid: subprocess.run(['sample', pid, '1', '-file', f'{DIR}/frozen-{SEED}.txt'], capture_output=True)
        else: bad('it is gone')
    global stop; stop = True
    say(f'--- {len(history)} acts, {len(trouble)} troubles')
    for k, v in sorted(slow.items()):
        v.sort(); print(f'   {k:28s} middle {v[len(v)//2]:5.0f}  worst tenth {v[int(len(v)*.9)]:5.0f}  worst {v[-1]:5.0f} ms  ({len(v)})')
    for n in list(dict.fromkeys(notes))[:5]: print('  ', n)
    sys.exit(bool(trouble))
main()
