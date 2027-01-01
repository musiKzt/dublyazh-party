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

Всего: **50** фрагментов, 5 жанров по 10 фильмов.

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

## Ужасы и мистика

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Ночь живых мертвецов](https://archive.org/details/Night.Of.The.Living.Dead_1080p) | 1968 | Джордж Ромеро | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [Night.Of.The.Living.Dead_1080p](https://archive.org/details/Night.Of.The.Living.Dead_1080p) |
| [Носферату. Симфония ужаса](https://archive.org/details/Nosferatu1922_58) | 1922 | Ф. В. Мурнау | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [Nosferatu1922_58](https://archive.org/details/Nosferatu1922_58) |
| [Призрак оперы](https://archive.org/details/the-phantom-of-the-opera-1925_202505) | 1925 | Руперт Джулиан | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-phantom-of-the-opera-1925_202505](https://archive.org/details/the-phantom-of-the-opera-1925_202505) |
| [Карнавал душ](https://archive.org/details/CarnivalofSouls) | 1962 | Херк Харви | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [CarnivalofSouls](https://archive.org/details/CarnivalofSouls) |
| [Дом на холме с привидениями](https://archive.org/details/house_on_haunted_hill_ipod) | 1959 | Уильям Касл | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [house_on_haunted_hill_ipod](https://archive.org/details/house_on_haunted_hill_ipod) |
| [Последний человек на Земле](https://archive.org/details/TheLastManOnEarthHD) | 1964 | Убальдо Рагона, Сидни Салкоу | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [TheLastManOnEarthHD](https://archive.org/details/TheLastManOnEarthHD) |
| [Маленький магазинчик ужасов](https://archive.org/details/The_Little_Shop_of_Horrors.mpeg) | 1960 | Роджер Корман | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [The_Little_Shop_of_Horrors.mpeg](https://archive.org/details/The_Little_Shop_of_Horrors.mpeg) |
| [План 9 из открытого космоса](https://archive.org/details/plan-9-from-outer-space) | 1959 | Эд Вуд | 5:00–7:00 | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | [plan-9-from-outer-space](https://archive.org/details/plan-9-from-outer-space) |
| [Кабинет доктора Калигари](https://archive.org/details/the-cabinet-of-dr.-caligari-1920-by-robert-wiene) | 1920 | Роберт Вине | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-cabinet-of-dr.-caligari-1920-by-robert-wiene](https://archive.org/details/the-cabinet-of-dr.-caligari-1920-by-robert-wiene) |
| [Белый зомби](https://archive.org/details/white_zombie) | 1932 | Виктор Галперин | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [white_zombie](https://archive.org/details/white_zombie) |

## Фантастика

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Метрополис](https://archive.org/details/metropolis-1927_202511) | 1927 | Фриц Ланг | 10:00–12:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [metropolis-1927_202511](https://archive.org/details/metropolis-1927_202511) |
| [Аэлита](https://archive.org/details/aelita-queen-of-mars-1924_202506) | 1924 | Яков Протазанов | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [aelita-queen-of-mars-1924_202506](https://archive.org/details/aelita-queen-of-mars-1924_202506) |
| [Затерянный мир](https://archive.org/details/TheLostWorld1925) | 1925 | Гарри О. Хойт | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [TheLostWorld1925](https://archive.org/details/TheLostWorld1925) |
| [Двадцать тысяч льё под водой](https://archive.org/details/20000LeaguesUndertheSea) | 1916 | Стюарт Пэтон | 4:00–6:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [20000LeaguesUndertheSea](https://archive.org/details/20000LeaguesUndertheSea) |
| [Облик грядущего](https://archive.org/details/things_to_come_ipod) | 1936 | Уильям Кэмерон Мензис | 8:00–10:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [things_to_come_ipod](https://archive.org/details/things_to_come_ipod) |
| [Планета-призрак](https://archive.org/details/Phantom_Planet) | 1961 | Уильям Маршалл | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [Phantom_Planet](https://archive.org/details/Phantom_Planet) |
| [Первый корабль на Венеру](https://archive.org/details/FirstSpaceshipOnVenusMPEG) | 1960 | Курт Метциг | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [FirstSpaceshipOnVenusMPEG](https://archive.org/details/FirstSpaceshipOnVenusMPEG) |
| [Путешествие на планету доисторических женщин](https://archive.org/details/VoyagetothePlanetofPrehistoricWomen) | 1967 | Питер Богданович | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [VoyagetothePlanetofPrehistoricWomen](https://archive.org/details/VoyagetothePlanetofPrehistoricWomen) |
| [Подростки из космоса](https://archive.org/details/teenagers_from_outerspace) | 1959 | Том Грейнджер | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [teenagers_from_outerspace](https://archive.org/details/teenagers_from_outerspace) |
| [Землеройки-убийцы](https://archive.org/details/The_Killer_Shrews_1959) | 1959 | Рэй Келлогг | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [The_Killer_Shrews_1959](https://archive.org/details/The_Killer_Shrews_1959) |

## Детектив и нуар

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Чужак](https://archive.org/details/TheStranger720p) | 1946 | Орсон Уэллс | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [TheStranger720p](https://archive.org/details/TheStranger720p) |
| [Одетая для убийства](https://archive.org/details/dressed-to-kill-1946) | 1946 | Рой Уильям Нил | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [dressed-to-kill-1946](https://archive.org/details/dressed-to-kill-1946) |
| [Объезд](https://archive.org/details/Detour1945_201808) | 1945 | Эдгар Г. Ульмер | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [Detour1945_201808](https://archive.org/details/Detour1945_201808) |
| [Внезапно](https://archive.org/details/suddenly) | 1954 | Льюис Аллен | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [suddenly](https://archive.org/details/suddenly) |
| [Автостопщик](https://archive.org/details/Hitch_Hiker) | 1953 | Ида Лупино | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [Hitch_Hiker](https://archive.org/details/Hitch_Hiker) |
| [Большой комбо](https://archive.org/details/The_Big_Combo_1955) | 1955 | Джозеф Х. Льюис | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [The_Big_Combo_1955](https://archive.org/details/The_Big_Combo_1955) |
| [Канзас-Сити: секретно](https://archive.org/details/kansascityconfidencial) | 1952 | Фил Карлсон | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [kansascityconfidencial](https://archive.org/details/kansascityconfidencial) |
| [Алая улица](https://archive.org/details/ScarletStreet) | 1945 | Фриц Ланг | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [ScarletStreet](https://archive.org/details/ScarletStreet) |
| [Женщина в окне](https://archive.org/details/the-woman-in-the-window-1944) | 1944 | Фриц Ланг | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-woman-in-the-window-1944](https://archive.org/details/the-woman-in-the-window-1944) |
| [Поздно для слёз](https://archive.org/details/too-late-for-tears-1949) | 1949 | Байрон Хэскин | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [too-late-for-tears-1949](https://archive.org/details/too-late-for-tears-1949) |

## Приключения

| Фильм | Год | Режиссёр | Фрагмент | Лицензия | Источник |
| --- | --- | --- | --- | --- | --- |
| [Книга джунглей](https://archive.org/details/JungleBook1942_201701) | 1942 | Золтан Корда | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [JungleBook1942_201701](https://archive.org/details/JungleBook1942_201701) |
| [Месть Тарзана](https://archive.org/details/tarzans_revenge) | 1938 | Д. Росс Ледерман | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [tarzans_revenge](https://archive.org/details/tarzans_revenge) |
| [Багдадский вор](https://archive.org/details/TheThiefOfBagdad1924) | 1924 | Рауль Уолш | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [TheThiefOfBagdad1924](https://archive.org/details/TheThiefOfBagdad1924) |
| [Знак Зорро](https://archive.org/details/the-mark-of-zorro-1920_202310) | 1920 | Фред Нибло | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-mark-of-zorro-1920_202310](https://archive.org/details/the-mark-of-zorro-1920_202310) |
| [Три мушкетёра](https://archive.org/details/1921thethreemusketeers_silentclassic) | 1921 | Фред Нибло | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [1921thethreemusketeers_silentclassic](https://archive.org/details/1921thethreemusketeers_silentclassic) |
| [Железная маска](https://archive.org/details/iron_mask) | 1929 | Аллан Двон | 4:00–6:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [iron_mask](https://archive.org/details/iron_mask) |
| [Капитан Кидд](https://archive.org/details/CaptainKidd_) | 1945 | Роулэнд В. Ли | 5:00–7:00 | [Public Domain](https://creativecommons.org/licenses/publicdomain/) | [CaptainKidd_](https://archive.org/details/CaptainKidd_) |
| [Чёрный лебедь](https://archive.org/details/the-black-swan_202509) | 1942 | Генри Кинг | 5:00–7:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-black-swan_202509](https://archive.org/details/the-black-swan_202509) |
| [Морской ястреб](https://archive.org/details/the-sea-hawk-1924-with-sync-symphonic-music) | 1924 | Фрэнк Ллойд | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-sea-hawk-1924-with-sync-symphonic-music](https://archive.org/details/the-sea-hawk-1924-with-sync-symphonic-music) |
| [Гаучо](https://archive.org/details/the-gaucho-1927) | 1927 | Ф. Ричард Джонс | 4:00–6:00 | [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) | [the-gaucho-1927](https://archive.org/details/the-gaucho-1927) |
