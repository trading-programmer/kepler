"""Numbers as they are said: the model stumbles over 8.081 and 7:12. German and English; any other language stays as written."""
import re
from num2words import num2words

UNITS = {"de": {"%": "Prozent", "€": "Euro", "$": "Dollar", "GB": "Gigabyte", "MB": "Megabyte", "°C": "Grad"},
         "en": {"%": "percent", "€": "euros", "$": "dollars", "GB": "gigabytes", "MB": "megabytes", "°C": "degrees"}}

def spoken(text, language):
    lang = (language or "").split("-")[0].lower()
    if lang not in UNITS: return text
    say = lambda s, **o: num2words(int(s), lang=lang, **o); german = lang == "de"
    digits = lambda s: " ".join(say(d) for d in s)
    def clock(m):
        h, minutes = int(m[1]), int(m[2])
        if german: return f"{'ein' if h == 1 else say(h)} Uhr" + (f" {say(minutes)}" if minutes else "")
        return say(h) + (f" {'oh ' if minutes < 10 else ''}{say(minutes)}" if minutes else " o'clock")
    t = re.sub(r"\b([01]?\d|2[0-4]):([0-5]\d)\b" + (r"(?:\s*Uhr\b)?" if german else ""), clock, text)
    t = re.sub(r"(?<![\w.,])\d{1,3}(?:[.]\d{3})+(?![\w]|[.,]\d)" if german else r"(?<![\w.,])\d{1,3}(?:,\d{3})+(?![\w]|[.,]\d)", lambda m: re.sub(r"\D", "", m[0]), t)
    if german: t = re.sub(r"\b(\d{1,2})\.(\d{1,2})\.(?=\s|$|,)", lambda m: f"{say(m[1], to='ordinal')}n {say(m[2], to='ordinal')}n", t)
    for unit, word in UNITS[lang].items(): t = re.sub(rf"(\d)\s*{re.escape(unit)}(?!\w)", rf"\1 {word}", t)
    t = re.sub(r"\$\s*(\d[\d.,]*\d|\d)", rf"\1 {UNITS[lang]['$']}", t)
    t = re.sub(r"(?<![\w.])(\d+)" + ("," if german else r"\.") + r"(\d+)(?![\w]|[.,]\d)", lambda m: f"{say(m[1])} {'Komma' if german else 'point'} {digits(m[2])}", t)
    return re.sub(r"(?<![\w.])(\d+)(?!\w|[.,]\d)", lambda m: say(m[1]) if len(m[1]) < 10 else digits(m[1]), t)
