"""What to call the regions of each country, and which of Natural Earth's to put together.

Natural Earth has districts for some countries and regions for others, with names in a mix of
languages. This makes each country's list one that people would know: the 18 regions of France
instead of its 101 departments, for example. borders.py and pick.py use it.
"""

import re
import unicodedata
from collections import Counter, defaultdict

import numpy as np
import pyogrio
import shapely

SMALLEST = 3000  # Leave countries smaller than this many square kilometers whole.
# Leave these whole too. The US has better borders, Cyprus's overlap, and Cape Verde's are far off.
WHOLE = {"ATA", "ATF", "CPV", "CYP", "PRI", "USA"}

# Countries to put together by Natural Earth's own larger regions, or by the four nations of the UK.
BY_REGION = {"FRA", "ITA", "ESP", "PHL", "SVN", "LVA", "UGA", "AZE", "HUN", "BEL", "MKD", "BFA", "GIN", "KOS", "LKA"}
TOGETHER = {
    "GBR": "geonunit",
    "IRL": "iso_3166_2",  # Cities with the county around them.
    **{code: "region" for code in BY_REGION},
}

# Islands and leftovers without a name of their own, that only count toward the country.
UNNAMED = {"CHN": ["Paracel Islands"], "NOR": ["Bouvet Island"], "AUS": ["Macquarie Island"]} | {
    "NZL": [f"{name} Islands" for name in ("Auckland", "Campbell", "Antipodes", "Kermadec", "Snares", "Three Kings")]
}


def table(text):
    """Lines of "COUNTRY: old = new; old = new"."""
    lines = [line.split(": ", 1) for line in text.strip().splitlines()]
    return {code: dict(pair.split(" = ") for pair in pairs.split("; ")) for code, pairs in lines}


# New names, by the old one or by Natural Earth's code. Regions that get the same name are put together.
NAMES = table("""
AFG: AFG-1769 = Panjshir; AFG-1753 = Daykundi; Urozgan = Uruzgan; Ghōr = Ghor
ARE: Sayh Mudayrah = Fujairah
ARG: AR-C = Buenos Aires City; AR-B = Buenos Aires Province
AUS: Jervis Bay Territory = New South Wales; Lord Howe Island = New South Wales
AZE: Naxçıvan Autonomous Republic = Nakhchivan; Kalbajar-Lachin Economic Region = Kalbajar–Lachin; Yukhari Garabakh Economic Region = Upper Karabakh; Daghlig Shirvan Economic Region = Mountainous Shirvan
BEL: Capital Region = Brussels; Flemish = Flanders; Walloon = Wallonia
BGD: Barisal = Barishal
BGR: BG-22 = Sofia City; BG-23 = Sofia Province
BIH: Livno = Canton 10
BLR: BY-HM = Minsk City; BY-MI = Minsk Region; Mahilioŭ = Mogilev
BRA: Federal = Federal District
CHL: Santiago = Santiago Metropolitan Region; Magellan and the Chilean Antarctic = Magallanes
CIV: Dix-Huit Montagnes = Montagnes
CMR: Adamawa = Adamaoua
COL: Archipelago of Saint Andréws = San Andrés and Providencia
CZE: Plzeň- = Plzeň; South Bohemian = South Bohemia; Moravian-Silesian = Moravia-Silesia; South Moravian = South Moravia; Central Bohemian = Central Bohemia
DEU: Free Hanseatic Bremen = Bremen; Mecklenburg-Western Pomerania = Mecklenburg-Vorpommern
DJI: Djibouti = Djibouti City
DNK: Denmark = Capital Region
DOM: Nacional = Santo Domingo City; Santo Domingo = Santo Domingo Province
DZA: Tamanghasset = Tamanrasset
ESP: Andalucía = Andalusia; Canary Is. = Canary Islands; Castilla y León = Castile and León; Castilla-La Mancha = Castilla–La Mancha; Cataluña = Catalonia; Foral de Navarra = Navarre; Islas Baleares = Balearic Islands; País Vasco = Basque Country; Valenciana = Valencian Community; Aragón = Aragon
FIN: Finland Proper = Southwest Finland; Tavastia Proper = Kanta-Häme; Päijänne Tavastia = Päijät-Häme
FRA: Bretagne = Brittany; Corse = Corsica; Guyane française = French Guiana; Normandie = Normandy; Provence-Alpes-Côte-d'Azur = Provence-Alpes-Côte d’Azur
GIN: Boke = Boké
GRC: Centre Macedonia = Central Macedonia; Thessalia = Thessaly
GRL: Pituffik = Qaasuitsup
GTM: Guatemala = Guatemala Department
GUY: GUY-679 = Essequibo Islands–West Demerara
HRV: HR-21 = Zagreb City; HR-01 = Zagreb County; Primorje-Gorski = Primorje-Gorski Kotar
IRQ: Al Anbar = Anbar; Al Muthanna = Muthanna; Al-Qādisiyyah = Al-Qadisiyyah
ISL: Austurland = Eastern; Capital = Capital Region; Reykjavík = Capital Region
ITA: Lombardia = Lombardy; Piemonte = Piedmont; Sardegna = Sardinia; Toscana = Tuscany; Valle d'Aosta = Aosta Valley; Trentino-Alto Adige = Trentino–South Tyrol
KAZ: KAZ-4829 = Almaty City; KAZ-3207 = Almaty Region; Nur-Sultan = Astana
KHM: Kam = Kampong Speu
KOS: Gnjilane = Gjilan; Kosovska Mitrovica = Mitrovica; Peć = Peja; Uroševac = Ferizaj; Đakovica = Gjakova
KWT: Capital = Kuwait City
LAO: LAO-3283 = Vientiane City; LAO-3284 = Vientiane Province
LKA: Basnāhira paḷāta = Western; Dakuṇu paḷāta = Southern; Madhyama paḷāta = Central; Næ̆gĕnahira paḷāta = Eastern; Sabaragamuva paḷāta = Sabaragamuwa; Uturu paḷāta = Northern; Uturumæ̆da paḷāta = North Central; Vayamba paḷāta = North Western; Ūva paḷāta = Uva
MAR: Fès-méknas-boulmane = Fès-Boulemane; Doukkala Abda = Doukkala-Abda; Suss-Massa-Draa = Souss-Massa-Draa
MDA: MDA-1645 = Transnistria; Camenca = Transnistria; Grigoriopol = Transnistria; Comrat = Gagauzia; Bender = Transnistria
MDG: MDG-5862 = Analamanga; MDG-5871 = Bongolava; MDG-5881 = Vakinankaratra; MDG-5875 = Itasy; MDG-5863 = Analanjirofo; MDG-5868 = Atsinanana; MDG-5860 = Alaotra-Mangoro
MEX: Mexico = Mexico City
MKD: Strumica = Southeastern; Bosilovo = Southeastern; Gevgelija = Southeastern; Jegunovce = Polog; Tearce = Polog; Tetovo = Polog; Vrapčište = Polog; Staro Nagoričane = Northeastern; Oslomej = Southwestern; Drugovo = Southwestern; Plasnica = Southwestern; Mogila = Pelagonia; Rosoman = Vardar; Greater Skopje = Skopje; Zrnovci = Eastern
MLI: Tombouctou = Timbuktu; Wassoulou = Sikasso
MOZ: MOZ-1927 = Maputo Province; MOZ-5854 = Maputo City
MWI: MWI-1194 = Karonga
NOR: Nord-Trøndelag = Trøndelag; Sør-Trøndelag = Trøndelag; Hedmark = Innlandet; Oppland = Innlandet; Aust-Agder = Agder; Vest-Agder = Agder; Hordaland = Vestland; Sogn og Fjordane = Vestland
NPL: Bhojpur = Kosi Zone
PAK: Federally Administered Tribal Areas = Khyber Pakhtunkhwa; Islamabad Capital Territory = Islamabad
PAN: comarca Ngäbe-Buglé = Ngäbe-Buglé; Ngöbe-Buglé Comarca = Ngäbe-Buglé; Emberá-Wounaan Comarca = Emberá-Wounaan; Panamá = Panamá Province
PER: PER-591 = Lima Region; PER-587 = Lima City; Cusco Departament = Cusco; Huanuco = Huánuco
PHL: Autonomous Region in Muslim Mindanao (ARMM) = Muslim Mindanao; CALABARZON (Region IV-A) = Calabarzon; Dinagat Islands (Region XIII) = Caraga; MIMAROPA (Region IV-B) = Mimaropa; National Capital Region = Metro Manila; SOCCSKSARGEN (Region XII) = Soccsksargen; Cordillera Administrative Region (CAR) = Cordillera
PNG: of Bougainville = Bougainville
POL: Silesian Voivodeship = Silesia; Lesser Poland Voivodeship = Lesser Poland; Podkarpackie Voivodeship = Subcarpathia; Lower Silesian Voivodeship = Lower Silesia; Podlaskie Voivodeship = Podlaskie; Warmian-Masurian Voivodeship = Warmia-Masuria; West Pomeranian Voivodeship = West Pomerania; Pomeranian Voivodeship = Pomerania; Masovian Voivodeship = Masovia; Kuyavian-Pomeranian Voivodeship = Kuyavia-Pomerania; Świętokrzyskie Voivodeship = Holy Cross Province
RUS: RUS-2399 = Altai Krai; RUS-2400 = Altai Republic; RUS-2364 = Moscow Oblast; RUS-2365 = Moscow; Leningrad = Leningrad Oblast; Jewish = Jewish Autonomous Oblast; Autonomous Republic of Crimea = Crimea; Karachay-Cherkess Republic = Karachay-Cherkessia; Chechen Republic = Chechnya; Republic of North Ossetia-Alania = North Ossetia; Tuva Republic = Tuva; Udmurt Republic = Udmurtia; Chuvash Republic = Chuvashia; Sakha Republic = Sakha; Republic of Kalmykia = Kalmykia; Republic of Tatarstan = Tatarstan; Republic of Khakassia = Khakassia; Republic of Mordovia = Mordovia; Republic of Ingushetia = Ingushetia; Republic of Dagestan = Dagestan; Republic of Buryatia = Buryatia; Republic of Adygea = Adygea; Mari El Republic = Mari El; Komi Republic = Komi; Chukotka Autonomous Okrug = Chukotka; Yamalo-Nenets Autonomous Okrug = Yamalo-Nenets; Nenets Autonomous Okrug = Nenets; Khanty-Mansi Autonomous Okrug = Khanty-Mansi
SAU: Al-Jowf = Al Jawf; 'Asir = Asir; Ha'il = Hail; Al-Baha = Al Bahah; Al-Qassim = Al Qassim
SDN: West Soudan = West Darfur; Al Jazirah = Gezira
SOM: Banaadir = Mogadishu
SRB: Pomoravski = Pomoravlje
SVN: Gorenjska = Upper Carniola; Goriška = Gorizia; Jugovzhodna Slovenija = Southeast Slovenia; Koroška = Slovenian Carinthia; Notranjsko-kraška = Littoral–Inner Carniola; Obalno-kraška = Coastal–Karst; Osrednjeslovenska = Central Slovenia; Podravska = Drava; Pomurska = Mura; Savinjska = Savinja; Spodnjeposavska = Lower Sava; Zasavska = Central Sava
SYR: Western al-Samadania = Quneitra
TJK: Khujand = Sughd; districts of Republican Subordination = Republican Districts
TWN: TWN-1170 = Chiayi County; TWN-1171 = Chiayi City; TWN-1162 = Hsinchu County; TWN-1161 = Hsinchu City; Taichung City = Taichung
TZA: Mjini Magharibi = Zanzibar City
UKR: UKR-321 = Kyiv Oblast; UKR-4826 = Kyiv; Odessa = Odesa
UZB: UZ-TK = Tashkent City; UZ-TO = Tashkent Region; Xorazm = Khorezm; Surxondaryo = Surkhandarya; Qashqadaryo = Kashkadarya
VEN: Tachira = Táchira; Merida = Mérida; Capital = Caracas
VNM: Ho Chi Minh = Ho Chi Minh City; Đông Nam Bộ = Đồng Nai; Northeast Vietnam = Bắc Kạn; Red River Delta = Hưng Yên
YEM: YEM-3496 = Sanaa Governorate; YEM-3498 = Sanaa City; 'Adan = Aden; 'Amran = Amran; Ad Dali' = Dhale; Al Hudaydah = Hodeidah
""")

# Kinds of regions that names do well without.
KINDS = re.compile(
    r"( Prefecture| Voivodeship| Economic Region| Economic Prefecture| Regional Corporation| State| state|"
    r" Quarter| Zone| \(Region [IVX-]+\)| \([A-Z]+\))$|^Emirate of "
)
KEEP = {"Niger State", "Free State", "West Bank"}
# Names of only such words don't say where they are.
VAGUE = set(
    "area bank bay border borders capital center central centre city coast coastal delta dependencies district east eastern equatorial far federal gulf highlands lake lakes "
    "littoral lower maritime middle midlands nations north northeast northeastern northern northwest northwestern plateau "
    "plateaux province red region river sea south southeast southeastern southern southwest southwestern the unity "
    "upper west western nile islands windward leeward nord sud est ouest of mountains marches".split()
)


def rename(country, code, iso, name):
    names = NAMES.get(country, {})
    for key in (code, iso, name):
        if key in names:
            return names[key]
    if country == "JPN":  # Tokyo, not Tōkyō: that is how people write it in English.
        name = "".join(c for c in unicodedata.normalize("NFD", name) if c != "\u0304")
    return name if name in KEEP else KINDS.sub("", name).replace("'", "’")


def code_of(name):
    """A name as it goes in a link."""
    plain = name
    for old, new in {"ł": "l", "Ł": "L", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ı": "i", "ə": "a", "ß": "ss", "æ": "ae"}.items():
        plain = plain.replace(old, new)
    plain = unicodedata.normalize("NFD", plain)
    return re.sub(r"[^A-Z0-9]", "", plain.upper())


def group(rows):
    """Put one country's regions together. `rows` are (country, code, iso, name, larger region or nothing).

    Returns {name: [codes]}, with nothing as the name for leftovers.
    """
    groups = defaultdict(list)
    for country, code, iso, name, larger in rows:
        if not name or name in UNNAMED.get(country, []):
            groups[None].append(code)
        elif country == "IRL":
            groups[{"IE-D": "Dublin"}.get(iso, name)].append(code)
        else:
            groups[rename(country, code, iso, larger or name)].append(code)
    return dict(groups)


def area_of(shape):
    """Square kilometers on the ground, on a sphere of the same area as the Earth."""
    rad = lambda points: np.column_stack([np.radians(points[:, 0]), np.sin(np.radians(points[:, 1]))]) * 6371.0072
    return shapely.area(shapely.transform(shapely.segmentize(shape, 0.1), rad))


def read_regions(path):
    """The regions of each country that isn't left whole: {country: (names, shapes)}, by Natural Earth's codes.

    The last name can be nothing, for leftovers.
    """
    columns = ["adm1_code", "adm0_a3", "iso_3166_2", "name", "name_en", "region", "geonunit"]
    frame = pyogrio.read_dataframe(path, columns=columns)
    found = {}
    for country, rows in frame.groupby("adm0_a3"):
        shape = dict(zip(rows.adm1_code, shapely.make_valid(rows.geometry.values)))
        if country in WHOLE or len(rows) < 2 or sum(area_of(s) for s in shape.values()) < SMALLEST:
            continue
        larger = rows[TOGETHER[country]].fillna("") if country in TOGETHER else [None] * len(rows)
        names = rows.name_en.fillna(rows.name).fillna("")
        groups = group([(country, *row) for row in zip(rows.adm1_code, rows.iso_3166_2, names, larger)])
        order = sorted(groups, key=lambda name: name is None)
        found[country] = (order, [shapely.union_all([shape[code] for code in groups[name]]) for name in order])
    return found


def full_names(names, countries):
    """Add the country to names that are vague, or that more than one place has.

    `names` are (country's name, region's name), and `countries` all names of countries and US states.
    """
    times = Counter([name for _, name in names] + list(countries))
    vague = lambda name: name not in KEEP and all(word in VAGUE for word in re.split(r"[ -]", name.lower()))
    return [f"{name}, {country}" if times[name] > 1 or vague(name) else name for country, name in names]
