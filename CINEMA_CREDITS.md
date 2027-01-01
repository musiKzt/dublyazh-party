# Атрибуция онлайн-кинотеки

В разделе «Кинотека» игры «Дубляж Пати» показываются двухминутные фрагменты
открытых фильмов, и любой из них можно выбрать для свободного дубляжа.
Для просмотра видео не хранится в проекте и не проксируется сервером:
браузер загружает его напрямую с [Internet Archive](https://archive.org/) по клику
на карточку. При выборе «Озвучить фрагмент» сервер один раз вырезает этот
фрагмент в `DATA_DIR/cinema-clips`, удаляет оригинальный звук и добавляет
трёх ролей для свободной импровизации. Статус Public Domain / CC0 указан в
карточке фильма на Internet Archive и продублирован в
[`app/cinema.json`](app/cinema.json).

Это классические фильмы, находящиеся в общественном достоянии (по данным площадки),
а не современные коммерческие премьеры. Статус общественного достояния зависит от
страны; если вы не уверены в правовом режиме у себя, используйте ссылку на
первоисточник для проверки. Проект не связан с Internet Archive.

Каталог и лицензии пересобираются и проверяются скриптом:

```powershell
.\.venv\Scripts\python.exe scripts\build_cinema.py
```

Всего: **10** фрагментов-импровизаций. Категории: «Комедия».

## Комедия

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
