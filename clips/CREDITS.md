# Атрибуция открытых сцен

В проекте есть две полноценные сцены с несколькими репликами на роль. Это
фрагменты открытых фильмов Blender Foundation, распространяемых по лицензии
[Creative Commons Attribution 3.0 Unported (CC BY 3.0)](https://creativecommons.org/licenses/by/3.0/).
Лицензия разрешает копирование, распространение, изменение (в том числе дубляж
и нарезку) и коммерческое использование при условии указания автора и
лицензии. Указание сохранено в карточке клипа в приложении, в JSON-файлах
(`credit`) и на этой странице.

Проект «Дубляж Пати» не связан с Blender Foundation и не является официальным
продуктом Blender. Blender Foundation не одобряла и не проверяла игру.

## Sintel — сцена «Синтэль: разговор с шаманом»

- **Файл:** `clips/sintel_shaman.mp4`, метаданные — `clips/sintel_shaman.json`.
- **Фильм:** Sintel (2010), Durian Open Movie Project.
- **Автор:** © Blender Foundation | [durian.blender.org](https://durian.blender.org/).
- **Лицензия:** CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/.
- **Официальная страница и загрузка:** https://durian.blender.org/download/.
- **Исходный файл:** `sintel-1280-surround.mp4` (http://peach.themazzone.com/durian/movies/sintel-1280-surround.mp4).
- **Русские субтитры:** официальные субтитры `sintel_ru.srt` с durian.blender.org (https://durian.blender.org/wp-content/content/subtitles/sintel_ru.srt).
- **Изменения:** вырезан фрагмент 01:46.500–02:37.000; оригинальный звук
  удалён; кадр приведён к 1280×720, 24 fps; порядок реплик и роли разметил
  проект для игры; части текста объединены в реплики по смыслу.
- **Содержание:** 2 роли (Шаман — 8 реплик, Синтэль — 4 реплики), 12 реплик,
  длительность 50,5 с.

## Tears of Steel — сцена «Слёзы стали: расставание»

- **Файл:** `clips/tears_of_steel_breakup.mp4`, метаданные — `clips/tears_of_steel_breakup.json`.
- **Фильм:** Tears of Steel (2012), Mango Open Movie Project.
- **Автор:** © Blender Foundation | [mango.blender.org](https://mango.blender.org/).
- **Лицензия:** CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/.
- **Официальная страница и загрузка:** https://mango.blender.org/download/.
- **Исходный файл:** `tears_of_steel_720p.mov` (http://ftp.nluug.nl/pub/graphics/blender/demo/movies/ToS/tears_of_steel_720p.mov).
- **Русские субтитры:** официальные субтитры `TOS-ru.srt` с mango.blender.org (https://download.blender.org/demo/movies/ToS/subtitles/TOS-ru.srt).
- **Изменения:** вырезан фрагмент 00:22.500–00:54.500; оригинальный звук
  удалён; кадр приведён к 1280×720, 24 fps; порядок реплик и роли разметил
  проект для игры; части текста объединены в реплики по смыслу.
- **Содержание:** 3 роли (Селия — 3 реплики, Том — 6 реплик, Робот — 1 реплика),
  10 реплик, длительность 32 с.

## Как созданы файлы

Сцены нарезаны скриптом `scripts/make_open_scenes.py` из исходных фильмов,
скачанных с официальных страниц. Оригинальные фильмы в репозиторий не входят —
только короткие фрагменты под игру. Повторить нарезку:

```powershell
.\.venv\Scripts\python.exe scripts\make_open_scenes.py --download
```

Превью-кадры `clips/sintel_shaman.jpg` (кадр на 5-й секунде) и
`clips/tears_of_steel_breakup.jpg` (кадр на 5-й секунде) сделаны из этих же
фрагментов и распространяются на тех же условиях CC BY 3.0. Кадр обрезан по
активной области без чёрных полей и приведён к 640×400. Превью трёх
оригинальных демо-клипов (`office_chaos.jpg`, `mars_delivery.jpg`,
`kitchen_night.jpg`) взяты из клипов, нарисованных скриптами проекта.

## Что не входит в библиотеку

Современные художественные фильмы и сериалы, их сценарии и переводы не
скачиваются и не встраиваются: открытая публикация сценария или субтитров не
даёт права на распространение и дубляж. Если у вас есть собственный
лицензированный материал, его можно добавить в `clips/` самостоятельно —
формат описан в README, ответственность за права несёт владелец сервера.
