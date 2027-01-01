from __future__ import annotations

"""Голосовые эффекты для записей.

Эффект выбирается игроком перед записью и сохраняется вместе с дублем.
В микс он применяется серверным ffmpeg к дорожке конкретной роли/реплики,
поэтому не зависит от браузера и одинаково звучит в предпросмотре микса у всех.
"""

DEFAULT_EFFECT = "none"

EFFECTS: dict[str, dict[str, str]] = {
    "none": {
        "label": "Обычный",
        "icon": "🎙",
        "description": "Твой голос без изменений.",
    },
    "robot": {
        "label": "Робот",
        "icon": "🤖",
        "description": "Металлический механический голос с лёгким эхом.",
    },
    "helium": {
        "label": "Гелий",
        "icon": "🎈",
        "description": "Высокий смешной голос.",
    },
    "demon": {
        "label": "Демон",
        "icon": "😈",
        "description": "Низкий тяжёлый голос.",
    },
    "echo": {
        "label": "Эхо",
        "icon": "🌀",
        "description": "Голос повторяется с задержкой.",
    },
    "telephone": {
        "label": "Телефон",
        "icon": "☎",
        "description": "Голос из старой телефонной трубки.",
    },
}

# Цепочки фильтров ffmpeg применяются после приведения входа к 48 кГц/stereo.
# Это фильтры из штатной сборки ffmpeg (Debian bookworm, ffmpeg 5.1, и локальный 9.1).
EFFECT_FILTERS: dict[str, str] = {
    "none": "",
    "robot": "tremolo=f=42:d=0.95,highpass=f=160,lowpass=f=3800,aecho=0.8:0.75:14:0.25,volume=1.15",
    "helium": "asetrate=64800,atempo=0.740741,aresample=48000",
    "demon": "asetrate=34560,atempo=1.388889,aresample=48000",
    "echo": "aecho=0.8:0.88:60|120:0.35|0.2,volume=1.05",
    "telephone": "highpass=f=320,lowpass=f=3400,volume=1.25",
}

EFFECT_ORDER = ("none", "robot", "helium", "demon", "echo", "telephone")


class EffectError(ValueError):
    """Неизвестный эффект голоса."""


def normalize_effect(value: object) -> str:
    """Приводит значение из формы/БД к известному id эффекта."""
    effect = str(value or DEFAULT_EFFECT).strip().lower()
    if effect not in EFFECTS:
        raise EffectError(f"Неизвестный эффект голоса: {value!r}")
    return effect


def effect_label(effect: object) -> str:
    try:
        key = normalize_effect(effect)
    except EffectError:
        key = DEFAULT_EFFECT
    return EFFECTS[key]["label"]


def effect_filter(effect: object) -> str:
    try:
        key = normalize_effect(effect)
    except EffectError:
        key = DEFAULT_EFFECT
    return EFFECT_FILTERS[key]


def public_effects() -> list[dict[str, str]]:
    return [{"id": key, **EFFECTS[key]} for key in EFFECT_ORDER]
