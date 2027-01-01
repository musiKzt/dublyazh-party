# Атрибуция онлайн-кинотеки

В каталоге игры «Дубляж Пати» показываются двухминутные фрагменты открытых
фильмов и сериалов: современные короткометражки Blender Studio (CC BY),
эпизоды фантастического веб-сериала Pioneer One (CC BY-NC-SA 4.0,
некоммерческое использование), независимая комедия 2024 года (CC BY-SA 4.0)
и классические комедии в общественном достоянии (Public Domain / CC0).
Часть фрагментов — сценарные сцены с текстом ролей на английском языке:
реплики и таймкоды взяты из английских субтитров тех же релизов Internet
Archive (файлы `.srt` в соответствующей записи); имена ролей «Голос 1–3»
назначены игрой, поскольку субтитры не содержат разметки говорящих.
Остальные фрагменты — свободная импровизация без готового текста.
Для просмотра видео не хранится в проекте и не проксируется сервером:
браузер загружает его напрямую с [Internet Archive](https://archive.org/)
по клику на карточку. При выборе «Озвучить фрагмент» сервер один раз вырезает
этот фрагмент в `DATA_DIR/cinema-clips`, удаляет оригинальный звук и создаёт
три роли. Лицензии указаны в карточке на Internet Archive и продублированы
в [`app/cinema.json`](app/cinema.json).

Это открытые произведения, а не современные коммерческие премьеры. Условия
лицензий (в том числе некоммерческое использование и ShareAlike) зависят от
конкретного фильма; проверяйте ссылку на первоисточник. Проект не связан с
Internet Archive и Blender Studio.

Каталог и лицензии пересобираются и проверяются скриптом:

```powershell
.\.venv\Scripts\python.exe scripts\build_cinema.py
```

Всего: **32** фрагментов-импровизаций. Категории: «Современная анимация», «Современные сериалы», «Современное кино», «Классическая комедия».

## Современная анимация

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Hero](https://archive.org/details/hero_20260106) | 2018 | Daniel Martinez Lara | 0:05–2:05 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [hero_20260106](https://archive.org/details/hero_20260106) |
| [Wing It!](https://archive.org/details/wing_it) | 2023 | Rik Schutte | 0:10–2:10 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [wing_it](https://archive.org/details/wing_it) |
| [Sprite Fright](https://archive.org/details/sprite-fright) | 2021 | Richard van der Oost | 0:30–2:30 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [sprite-fright](https://archive.org/details/sprite-fright) |
| [Spring](https://archive.org/details/springopenmovie) | 2019 | Andy Goralczyk | 0:30–2:30 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [springopenmovie](https://archive.org/details/springopenmovie) |
| [Космическая прачечная: Первый цикл](https://archive.org/details/CosmosLaundromatFirstCycle) | 2015 | Mathieu Auvray | 1:00–3:00 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [CosmosLaundromatFirstCycle](https://archive.org/details/CosmosLaundromatFirstCycle) |
| [Caminandes 3: Llamigos](https://archive.org/details/CaminandesLlamigos) | 2016 | Pablo Vázquez | 0:10–2:10 | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) | [CaminandesLlamigos](https://archive.org/details/CaminandesLlamigos) |
| [Космическая прачечная: Первый цикл (с текстом)](https://archive.org/details/CosmosLaundromatFirstCycle) | 2015 | Mathieu Auvray | 3:40–5:40 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [CosmosLaundromatFirstCycle](https://archive.org/details/CosmosLaundromatFirstCycle) |

## Современные сериалы

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Pioneer One · Эпизод 1](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2010 | Josh Bernhard, Bracey Smith | 2:00–4:00 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 2](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 2:30–4:30 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 3](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 1:30–3:30 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 4](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 2:00–4:00 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 5](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 2:30–4:30 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 6](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 2:00–4:00 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 1 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2010 | Josh Bernhard, Bracey Smith | 8:00–10:00 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 2 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 14:20–16:20 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 3 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 19:20–21:20 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 4 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 6:30–8:30 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 5 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 20:40–22:40 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |
| [Pioneer One · Эпизод 6 (с текстом)](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) | 2011 | Josh Bernhard, Bracey Smith | 7:20–9:20 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) | [pioneer.one.season1.720p.x264-vodo](https://archive.org/details/pioneer.one.season1.720p.x264-vodo) |

## Современное кино

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Свет! Камера! Мотор! Киномания](https://archive.org/details/aldersonproductions-lightscameraaction) | 2024 | Alderson Productions | 5:00–7:00 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [aldersonproductions-lightscameraaction](https://archive.org/details/aldersonproductions-lightscameraaction) |
| [Свет! Камера! Мотор! Киномания · Сцена 1](https://archive.org/details/aldersonproductions-lightscameraaction) | 2024 | Alderson Productions | 15:00–17:00 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [aldersonproductions-lightscameraaction](https://archive.org/details/aldersonproductions-lightscameraaction) |
| [Свет! Камера! Мотор! Киномания · Сцена 2](https://archive.org/details/aldersonproductions-lightscameraaction) | 2024 | Alderson Productions | 27:00–29:00 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | [aldersonproductions-lightscameraaction](https://archive.org/details/aldersonproductions-lightscameraaction) |

## Классическая комедия

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Его девушка Пятница](https://archive.org/details/his_girl_friday) | 1940 | Ховард Хоукс | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [his_girl_friday](https://archive.org/details/his_girl_friday) |
| [Генерал](https://archive.org/details/The_General_Buster_Keaton) | 1926 | Бастер Китон, Клайд Брукман | 4:00–6:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [The_General_Buster_Keaton](https://archive.org/details/The_General_Buster_Keaton) |
| [Шерлок-младший](https://archive.org/details/sherlockjr1924_201909) | 1924 | Бастер Китон | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [sherlockjr1924_201909](https://archive.org/details/sherlockjr1924_201909) |
| [Безопасность прежде всего](https://archive.org/details/safety-last-final_202506) | 1923 | Фред Ньюмейер, Сэм Тейлор | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [safety-last-final_202506](https://archive.org/details/safety-last-final_202506) |
| [Джон Доу](https://archive.org/details/meet_john_doe) | 1941 | Фрэнк Капра | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [meet_john_doe](https://archive.org/details/meet_john_doe) |
| [Моя любимая брюнетка](https://archive.org/details/my_favorite_brunette) | 1947 | Эллиотт Ньюджент | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [my_favorite_brunette](https://archive.org/details/my_favorite_brunette) |
| [Маклинток!](https://archive.org/details/mclintok_widescreen) | 1963 | Эндрю В. МакЛаглен | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [mclintok_widescreen](https://archive.org/details/mclintok_widescreen) |
| [Первая полоса](https://archive.org/details/the-front-page-1931_202402) | 1931 | Льюис Майлстоун | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-front-page-1931_202402](https://archive.org/details/the-front-page-1931_202402) |
| [Крики Африки](https://archive.org/details/AfricaScreams) | 1949 | Чарльз Бартон | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [AfricaScreams](https://archive.org/details/AfricaScreams) |
| [Шарада](https://archive.org/details/charade-1963-cary-grant-audrey-hepburn-comedy-mystery-romance-thriller-full-movie) | 1963 | Стэнли Донен | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [charade-1963-cary-grant-audrey-hepburn-comedy-mystery-romance-thriller-full-movie](https://archive.org/details/charade-1963-cary-grant-audrey-hepburn-comedy-mystery-romance-thriller-full-movie) |
