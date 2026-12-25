"""The live voices' engine: VoxCPM2 (openbmb, Apache-2.0) on the owner's Nvidia card, started by Kepler
(assistant/liveVoice.js, the protocol in assistant/voiceProgram.js).

    engine.py <model dir> <cache dir>

A voice is not trained: it is an example, a few seconds of sound and the words said in it, which the model goes on from.
One engine speaks with all of them. The model's language parts are kept in 4 bit (2.7 GB on the card in all), packed once
into the cache; an example is encoded once per file.
"""
import contextlib, ctypes, gc, hashlib, io, json, os, queue, sys, threading, time, types, warnings, wave
from pathlib import Path

os.environ.update(TQDM_DISABLE="1", HF_HUB_OFFLINE="1")
wire = os.fdopen(os.dup(1), "wb"); os.dup2(2, 1)  # nothing but answers on stdout
if sys.platform == "win32":
    # A process without a window gets EcoQoS and a coarse timer: ten times slower here (i7-13700H, RTX 4050, 2026-12-23).
    class Throttling(ctypes.Structure): _fields_ = [("version", ctypes.c_ulong), ("control", ctypes.c_ulong), ("state", ctypes.c_ulong)]
    kernel = ctypes.WinDLL("kernel32"); kernel.GetCurrentProcess.restype = ctypes.c_void_p
    me = ctypes.c_void_p(kernel.GetCurrentProcess()); kernel.SetProcessInformation(me, 4, ctypes.byref(Throttling(1, 5, 0)), 12)

import numpy as np, psutil, torch
import bitsandbytes as bnb
import transformers
from safetensors import safe_open
from transformers import LlamaTokenizerFast
from voxcpm.model.voxcpm2 import AudioVAEV2, VoxCPM2Model, VoxCPMConfig
from pace import slower
from quiet import Quiet
from spoken import spoken

transformers.logging.set_verbosity_error(); warnings.filterwarnings("ignore")
MODEL, CACHE = Path(sys.argv[1]), Path(sys.argv[2])
PACK = 1            # goes up when what is packed changes
STEPS, GUIDE = 10, 2.0
LENGTH = 2048       # example, first sentence and paragraph together, in tokens (6 a second of sound)
IDLE_S = 20 * 60    # nothing said for so long: it leaves the card
AIR_S = .1          # a slower voice gets a little more of a long pause, too
SURE = .4           # an end the model still stands by a piece later: 0.65 and up; one in the middle of a word: 0.14 at most
DOUBT = .1          # it broke off right after a piece it was not sure about (0.15 to 0.49): such a one does not go out yet
TRIES = 6           # so often a text is taken up again where it broke off
BACK = 6            # so many pieces before the break, a second: what is older goes out at once, nobody waits for the rest
MORE = {"de": " Ja."}
WAIT_S = .1         # so much silence stays before the first word: the model likes to begin with nearly a second
PAUSE_S = .55       # and so much of a pause: an example from a book makes them more than twice as long
SPARE_S = 1.5       # with less than so much still to be heard, it does not wait for a pause to cut at
END_S = .2          # silence after a text: a phone or its headphones swallow the last of a sound that just stops

log = lambda *a: print(*a, file=sys.stderr, flush=True)
lock = threading.Lock()
def say(head, body=b""):
    with lock: wire.write(json.dumps(head).encode() + b"\n" + body); wire.flush()


# ── the model ──
def config():
    c = VoxCPMConfig.model_validate_json((MODEL / "config.json").read_text(encoding="utf-8")); c.max_length = LENGTH
    return c

def sound_part(c):
    ck = torch.load(MODEL / "audiovae.pth", map_location="cpu", weights_only=True, mmap=True)
    vae = AudioVAEV2(config=c.audio_vae_config); vae.load_state_dict(ck.get("state_dict", ck))
    return vae.eval()

def skeleton(c, vae):
    tokenizer = LlamaTokenizerFast.from_pretrained(MODEL)
    with torch.device("meta"):
        torch.set_default_dtype(torch.bfloat16)
        try: return VoxCPM2Model(c, tokenizer, vae, device="cuda")
        finally: torch.set_default_dtype(torch.float32)

def pack(c, file):
    """The weights as the card needs them, layer by layer, the language parts in 4 bit: the package's own way builds the
    whole model in RAM as float32 first, about 9 GB."""
    log("packing the model for the card, once"); model = skeleton(c, AudioVAEV2(config=c.audio_vae_config))
    parts = {n: m for n, m in model.named_children() if n not in ("audio_vae", "stop_loss")}
    with safe_open(MODEL / "model.safetensors", framework="pt", device="cpu") as f:
        names = set(f.keys())
        def fill(module, at, squeeze):
            if "inv_freq" in module._buffers:  # computed, not stored
                with torch.device("cuda"): module.__init__(module.config)
            for name, p in list(module._parameters.items()):
                if p is not None: module._parameters[name] = torch.nn.Parameter(f.get_tensor(f"{at}.{name}").to("cpu" if isinstance(module, torch.nn.Embedding) else "cuda", torch.bfloat16), requires_grad=False)
            for name, child in list(module.named_children()):
                key = f"{at}.{name}"
                if squeeze and type(child) is torch.nn.Linear:
                    q = bnb.nn.Linear4bit(child.in_features, child.out_features, bias=child.bias is not None, compute_dtype=torch.bfloat16, quant_type="nf4")
                    q.load_state_dict({k: f.get_tensor(f"{key}.{k}") for k in ("weight", "bias") if f"{key}.{k}" in names}); setattr(module, name, q.to("cuda"))
                else: fill(child, key, squeeze)
        for name, part in parts.items(): fill(part, name, name in ("base_lm", "residual_lm"))
    sound = {k: v for k, v in sound_part(c).state_dict().items() if not k.startswith("encoder.")}
    part = file.with_suffix(".part"); CACHE.mkdir(parents=True, exist_ok=True); torch.save({"parts": parts, "sound": sound}, part); part.replace(file)
    del model, parts; gc.collect(); torch.cuda.empty_cache()

def load(c):
    file = CACHE / f"voxcpm2-4bit-{PACK}.pt"
    if not file.exists(): pack(c, file)
    kept = torch.load(file, map_location="cpu", weights_only=False, mmap=True)  # our own file: whole modules, not a download
    vae = AudioVAEV2(config=c.audio_vae_config); vae.encoder = None; model = skeleton(c, vae)
    def move(q):  # moving a packed layer leaves behind what it is unpacked with
        for k, v in vars(q).items():
            if torch.is_tensor(v): setattr(q, k, v.to("cuda"))
            elif type(v) is type(q): move(v)
    for name, part in kept["parts"].items():
        words = part.embed_tokens if name == "base_lm" else None
        if words is not None: part.embed_tokens = None
        part.to("cuda")
        if words is not None:  # 0.3 GB read once per text: it stays in RAM
            look = type(words).forward; words.forward = lambda ids, w=words: look(w, ids.cpu()).to("cuda"); part.embed_tokens = words
        setattr(model, name, part)
    for m in model.modules():
        if isinstance(m, bnb.nn.Linear4bit): move(m.weight.quant_state); m.quant_state = m.weight.quant_state
    vae.load_state_dict(kept["sound"], strict=False); vae.to("cuda")
    for lm in (model.base_lm, model.residual_lm): lm.setup_cache(1, c.max_length, "cuda", torch.bfloat16)
    del kept; gc.collect(); torch.cuda.empty_cache()
    return model.eval()

class Taped:
    """The card's commands for one step, recorded once and played back whole: launched one by one they kept the card
    waiting, three times as long."""
    pool = None
    def __init__(self, fn): self.fn, self.tapes = fn, {}
    def __call__(self, *args):
        key = tuple(tuple(a.shape) for a in args)
        if key not in self.tapes:
            given = [a.clone() for a in args]; [self.fn(*given) for _ in range(2)]; torch.cuda.synchronize(); graph = torch.cuda.CUDAGraph()
            with torch.cuda.graph(graph, pool=Taped.pool): out = self.fn(*given)
            Taped.pool = graph.pool(); self.tapes[key] = (graph, given, out)
        graph, given, out = self.tapes[key]
        for g, a in zip(given, args): g.copy_(a, non_blocking=True)
        graph.replay(); return out

def tape(model):
    decoder = model.feat_decoder; solve = decoder.solve_euler
    one = Taped(lambda x, ts, mu, cond, guide: solve(x=x, t_span=ts, mu=mu, cond=cond, cfg_value=guide, use_cfg_zero_star=True))
    decoder.solve_euler = lambda x, t_span, mu, cond, cfg_value=GUIDE, **_: one(x, t_span, mu, cond, torch.tensor(cfg_value, device=x.device, dtype=x.dtype)).clone()
    for lm in (model.base_lm, model.residual_lm): lm.forward_step = Taped(lm.forward_step)
    enc = model.feat_encoder; plain, step = enc.forward, Taped(enc.forward)
    enc.forward = lambda x: step(x).clone() if x.shape[1] == 1 else plain(x)


# ── a voice ──
class Voices:
    """{ sound, words, whose? }: the example's file and what is said in it; whose: another file for whose voice it is, the
    example's own unless given. Encoded on the processor, kept in the cache by what the files hold."""
    def __init__(self, c): self.c, self.encoder, self.known = c, None, {}
    def get(self, v):
        files = [Path(v["sound"]), Path(v.get("whose") or v["sound"])]; key = hashlib.sha256(b"".join(hashlib.sha256(f.read_bytes()).digest() for f in files)).hexdigest()[:24]
        if key not in self.known:
            file = CACHE / f"voice-{key}.pt"
            if not file.exists():
                CACHE.mkdir(parents=True, exist_ok=True); torch.save({"example": self.encode(files[0], "left"), "whose": self.encode(files[1], "right")}, file)
            self.known[key] = torch.load(file, weights_only=True)
        k = self.known[key]; return {"mode": "ref_continuation", "ref_audio_feat": k["whose"], "audio_feat": k["example"], "prompt_text": v["words"]}
    def encode(self, file, side):
        if not self.encoder: vae = sound_part(self.c); self.encoder = types.SimpleNamespace(audio_vae=vae, device="cpu", patch_size=self.c.patch_size, chunk_size=vae.chunk_size, _encode_sample_rate=vae.sample_rate)
        with torch.inference_mode(): return VoxCPM2Model._encode_wav(self.encoder, str(file), padding_mode=side).clone()

class Speech:
    """The texts of one answer go on from its first: begun anew, a paragraph sounded like a stranger joining in. Always
    from the first, never from the one before: a copy of a copy got tinnier each time."""
    def __init__(self, model):
        self.model, self.turn, self.first, self.end = model, None, None, 0.
        # What the model thinks of a piece, being its last one, is known before the piece is made; when to stop is decided here.
        head = model.stop_head; model.lm_to_dit_proj.register_forward_pre_hook(lambda _, x: setattr(self, "end", torch.softmax(head(model.stop_actn(model.stop_proj(x[0]))).float(), -1)[0, 1].item()))
        model.stop_head = Never()
    def speak(self, text, example, turn, language, out=lambda: 0, guide=GUIDE):
        """Its pieces of sound. A number instead: only so many samples count, what came after them is said again. out: how
        many of them are on their way and cannot be taken back."""
        said, feats = spoken(text, language), []; on = turn is not None and turn == self.turn and self.first
        cache = self.model.merge_prompt_cache(example, " " + self.first[0], self.first[1]) if on else example
        for n in range(TRIES):
            # Taken up again it gets one more little word to go on to, which is cut off: with that it says the word it stumbled over.
            more, sound, last = (MORE.get(language, " Yes.") if n else ""), [], None; torch.manual_seed(7 + n)
            steps = self.model.generate_with_prompt_cache_streaming(target_text=(" " if on else "") + said + more, prompt_cache={**cache, "audio_feat": torch.cat([cache["audio_feat"], *(f.squeeze(0) for f in feats)])}, inference_timesteps=STEPS, cfg_value=guide, max_len=500)
            broken, start = False, len(feats)
            try:
                with primed(self.model.audio_vae, feats[-12:]):
                    for audio, _, seq in steps:
                        if last is not None: broken = self.end < SURE; break
                        feats.append(seq[-1].float().cpu()); audio = audio.float().cpu().numpy().ravel(); size = len(audio); sound.append(audio)
                        if self.end > .5 and len(feats) > 3: last = audio
                        elif not n: yield audio
            finally: steps.close()
            if not n and not broken:
                if last is not None: yield last
                break
            if n and not broken and (cut := before_last(np.concatenate(sound), self.model.sample_rate)): feats = feats[:start - (-cut // size)]; yield np.concatenate(sound)[:cut]; break
            if n == TRIES - 1: log("broke off in the middle of a word, and stays so"); yield np.concatenate(sound); break
            # It stumbled over a word, took it for the end, and would leave the rest out: again from a little before.
            if not n: log("broke off in the middle of a word: once more"); start = max(-(-out() // size), len(feats) - BACK); yield start * size
            feats = feats[:start]
        if not on: self.turn, self.first = turn, (said, torch.cat(feats, dim=1).squeeze(0))

def before_last(x, rate, quiet=.012, gap=10):
    """Where the last little word begins: in the middle of the pause before it. None when it was said without one."""
    n = rate // 100; still = np.sqrt((x[:len(x) // n * n].reshape(-1, n) ** 2).mean(1)) < quiet; end = len(still)
    while end and still[end - 1]: end -= 1
    a = end
    while a > gap and not still[a - gap:a].all(): a -= 1
    if a <= gap: return None
    b = a
    while a and still[a - 1]: a -= 1
    return (a + b) // 2 * n if 5 < end - b < 70 else None

class Never(torch.nn.Module):
    def forward(self, x): return x.new_tensor([[1, 0]])

@contextlib.contextmanager
def primed(vae, feats):
    """What is said again goes on from the sound before it, without a seam: its decoder hears that first."""
    plain = vae.streaming_decode
    @contextlib.contextmanager
    def decoding():
        with plain() as d:
            for f in feats: d.decode_chunk(f.flatten(1, 2).transpose(1, 2).to(next(vae.parameters()).device))
            yield d
    vae.streaming_decode = decoding
    try: yield
    finally: vae.streaming_decode = plain


# ── the sound ──
def wav(x, rate):
    b = io.BytesIO()
    with wave.open(b, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    return b.getvalue()

def pause(x, rate, first=.5, quiet=.012, long=.2):
    """Where to cut what is there: the middle of its last pause after `first` seconds, and whether that is a long one."""
    n = int(rate * .01); still = np.sqrt((x[:len(x) // n * n].reshape(-1, n) ** 2).mean(1)) < quiet; end = len(still)
    while end > first * 100:
        if not still[end - 1]: end -= 1; continue
        a = end
        while a and still[a - 1]: a -= 1
        if end - a >= long * 100 and a > first * 100: return (a + end) // 2 * n, end - a > 20
        end = a
    return None


def softest(x, rate):
    """Without any pause: the softest moment of what is there but for its first second and the last tenth."""
    n = int(rate * .01); e = np.sqrt((x[:len(x) // n * n].reshape(-1, n) ** 2).mean(1)); a, b = 100, len(e) - 10
    return ((a + int(np.convolve(e[a:b], np.ones(3) / 3, "same").argmin())) * n + n // 2, False) if b - a >= 30 else None


def brisk(x, rate, first, quiet=.005):
    """Without the wait before the first word, and no pause longer than PAUSE_S; a piece begins and ends in the middle of one."""
    n = rate // 100; still = np.sqrt((x[:len(x) // n * n].reshape(-1, n) ** 2).mean(1)) < quiet; keep = np.ones(len(x), bool); edge = np.flatnonzero(np.diff(np.concatenate([[0], still, [0]])))
    for a, b in edge.reshape(-1, 2):
        begins, ends = a == 0, b == len(still); most = int((WAIT_S if begins and first else PAUSE_S / 2 if begins or ends else PAUSE_S) * 100)
        if b - a > most: head = 0 if begins else most if ends else most // 2; keep[(a + head) * n:(b - most + head) * n] = False
    return x[keep]


def main():
    t = time.time(); c = config(); model = load(c); tape(model); rate = model.sample_rate; voices, speech, jobs, stopped = Voices(c), Speech(model), queue.Queue(), set()
    wanted = [0]  # when Kepler last asked it to stay, though nobody speaks
    def listen():
        for line in sys.stdin.buffer:
            j = json.loads(line)
            if "stop" in j: stopped.add(j["stop"])
            elif "stay" in j: wanted[0] = time.time()
            else: jobs.put(j)
        os._exit(0)
    def speak(j):
        v = j["voice"]; pace = v.get("pace") or 1; have, sent, hush, heard = np.zeros(0, np.float32), 0, Quiet(rate), 0.  # heard: until when there is something to hear
        def out(x, long):
            nonlocal heard
            x = brisk(hush(x), rate, not sent)
            if pace != 1: x = slower(x, rate, pace); x = np.concatenate([x, np.zeros(int(rate * AIR_S), np.float32)]) if long and pace < 1 else x
            w = wav(x, rate); say({"id": j["id"], "bytes": len(w)}, w); heard = max(heard, time.time()) + len(x) / rate
        def cut(x):
            """A real pause; when the listener would soon hear nothing, any stillness, in a word too, and then the softest moment."""
            if (at := pause(x, rate)) or heard - time.time() > SPARE_S: return at
            return pause(x, rate, 1., long=.07) or softest(x, rate)
        steps = speech.speak(j["text"], voices.get(v), j.get("turn"), v.get("language"), out=lambda: sent, guide=v.get("guide") or GUIDE)
        for piece in steps:
            if j["id"] in stopped: steps.close(); return
            again = isinstance(piece, int); have = have[:piece] if again else np.concatenate([have, piece])
            # Before the word is said again, what stands goes out: long enough to be heard until then, cut in the shortest pause.
            if (again or speech.end < DOUBT) and (at := pause(have[sent:], rate, 1.2, .012, .03) if again else cut(have[sent:])): out(have[sent:sent + at[0]], at[1]); sent += at[0]
        if len(have) > sent and (not sent or np.abs(have[sent:]).max() > .004): out(have[sent:], True)
        out(np.zeros(int(rate * END_S), np.float32), False)
    with torch.inference_mode():
        for text in ("Hello, this is a test.", "One more."):  # the tapes are recorded at the first sentences
            for _ in model.generate_with_prompt_cache_streaming(target_text=text, prompt_cache=None, inference_timesteps=STEPS, cfg_value=GUIDE, max_len=10): pass
        torch.cuda.empty_cache(); gc.collect()
        if sys.platform == "win32": kernel.SetProcessWorkingSetSize(me, ctypes.c_size_t(-1), ctypes.c_size_t(-1))  # what loading touched goes back to Windows
        log(f"ready after {time.time() - t:.0f} s, {torch.cuda.memory_reserved() / 1e9:.1f} GB on the card, {psutil.Process().memory_info().rss / 1e9:.1f} GB in RAM")
        threading.Thread(target=listen, daemon=True).start(); say({"ready": True}); away, last = None, time.time()
        while True:
            b = psutil.sensors_battery(); now = "on battery" if b and not b.power_plugged else None
            if now != away: away = now; say({"away": away})
            try: j = jobs.get(timeout=5)
            except queue.Empty:
                if time.time() - (last if away else max(last, wanted[0])) > IDLE_S: log("nothing said for a while: leaving the card"); return
                continue
            try:
                if j["id"] not in stopped: speak(j)
                say({"id": j["id"], "end": True})
            except Exception as e: log(f"failed: {e!r}"); say({"id": j["id"], "error": str(e)[:300]})
            stopped.discard(j["id"]); last = time.time()

if __name__ == "__main__": main()
