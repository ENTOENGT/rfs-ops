/**
 * 7 Dec (point 16): a city with more than one airport or seaport. When the customer names only the city ("Dubai"), the CRM
 * does not pick one: the person chooses (Dubai International DXB or Al Maktoum DWC). Air uses airports (IATA code),
 * sea (FCL / LCL) uses seaports (UN/LOCODE). Codes are from the UN/LOCODE list the CRM loads (src/data/ports.json).
 * shortcut: a fixed list of the cities RFS ships to most; add a city here when another one needs a choice.
 */
export type PortChoice = { code: string; name: string; iata?: string; says?: string[] };
type Place = { words: string[]; country: string; air?: PortChoice[]; sea?: PortChoice[] };

// `says`: words that name that one exactly ("maktoum" → DWC). The bare city name names none of them.
const PLACES: Place[] = [
  { words: ['dubai'], country: 'AE',
    air: [{ code: 'AEDXB', name: 'Dubai International Airport', iata: 'DXB', says: ['dubai international', 'dubai intl', 'dxb'] },
      { code: 'AEDWC', name: 'Al Maktoum International Airport (Dubai World Central)', iata: 'DWC', says: ['maktoum', 'dwc', 'dubai world central', 'dubai south'] }],
    sea: [{ code: 'AEJEA', name: 'Jebel Ali', says: ['jebel ali', 'jabel ali', 'jea'] }, { code: 'AEPRA', name: 'Port Rashid', says: ['rashid'] }] },
  { words: ['abu dhabi'], country: 'AE', sea: [{ code: 'AEKHL', name: 'Khalifa Port', says: ['khalifa'] }, { code: 'AEMZD', name: 'Mina Zayed', says: ['zayed'] }] },
  { words: ['sharjah'], country: 'AE', sea: [{ code: 'AESHJ', name: 'Khalid Port (Sharjah)', says: ['khalid'] }, { code: 'AEKLF', name: 'Khor Fakkan', says: ['khor fakkan', 'khorfakkan', 'fakkan'] }] },
  { words: ['london'], country: 'GB',
    air: [{ code: 'GBLHR', name: 'London Heathrow', iata: 'LHR', says: ['heathrow', 'lhr'] }, { code: 'GBLGW', name: 'London Gatwick', iata: 'LGW', says: ['gatwick', 'lgw'] },
      { code: 'GBSTN', name: 'London Stansted', iata: 'STN', says: ['stansted', 'stn'] }],
    sea: [{ code: 'GBLGP', name: 'London Gateway', says: ['gateway'] }, { code: 'GBFXT', name: 'Felixstowe', says: ['felixstowe'] }, { code: 'GBSOU', name: 'Southampton', says: ['southampton'] }] },
  { words: ['new york'], country: 'US', air: [{ code: 'USJFK', name: 'New York JFK', iata: 'JFK', says: ['jfk', 'kennedy'] }, { code: 'USEWR', name: 'Newark Liberty', iata: 'EWR', says: ['newark', 'ewr'] }] },
  { words: ['shanghai'], country: 'CN', air: [{ code: 'CNPVG', name: 'Shanghai Pudong', iata: 'PVG', says: ['pudong', 'pvg'] }, { code: 'CNSHA', name: 'Shanghai Hongqiao', iata: 'SHA', says: ['hongqiao'] }] },
  { words: ['mumbai', 'bombay'], country: 'IN', sea: [{ code: 'INNSA', name: 'Nhava Sheva (JNPT)', says: ['nhava', 'jnpt', 'nehru'] }, { code: 'INBOM', name: 'Mumbai Port', says: ['mumbai port', 'bombay port'] }] },
  { words: ['chennai', 'madras'], country: 'IN', sea: [{ code: 'INMAA', name: 'Chennai Port', says: ['chennai port'] }, { code: 'INKAT', name: 'Kattupalli', says: ['kattupalli'] }, { code: 'INENR', name: 'Ennore (Kamarajar)', says: ['ennore', 'kamarajar'] }] },
  { words: ['istanbul'], country: 'TR', air: [{ code: 'TRIST', name: 'Istanbul Airport', iata: 'IST', says: ['istanbul airport', 'ist'] }, { code: 'TRSAW', name: 'Istanbul Sabiha Gokcen', iata: 'SAW', says: ['sabiha', 'saw'] }] },
  { words: ['bangkok'], country: 'TH', air: [{ code: 'THBKK', name: 'Bangkok Suvarnabhumi', iata: 'BKK', says: ['suvarnabhumi', 'bkk'] }, { code: 'THDMK', name: 'Bangkok Don Mueang', iata: 'DMK', says: ['don mueang', 'dmk'] }],
    sea: [{ code: 'THLCH', name: 'Laem Chabang', says: ['laem chabang', 'chabang'] }, { code: 'THBKK', name: 'Bangkok (PAT)', says: ['pat', 'klong toey', 'khlong toei'] }] },
  { words: ['tokyo'], country: 'JP', air: [{ code: 'JPNRT', name: 'Tokyo Narita', iata: 'NRT', says: ['narita', 'nrt'] }, { code: 'JPHND', name: 'Tokyo Haneda', iata: 'HND', says: ['haneda', 'hnd'] }] },
  { words: ['paris'], country: 'FR', air: [{ code: 'FRCDG', name: 'Paris Charles de Gaulle', iata: 'CDG', says: ['charles de gaulle', 'cdg'] }, { code: 'FRORY', name: 'Paris Orly', iata: 'ORY', says: ['orly'] }] },
  { words: ['milan', 'milano'], country: 'IT', air: [{ code: 'ITMXP', name: 'Milan Malpensa', iata: 'MXP', says: ['malpensa', 'mxp'] }, { code: 'ITLIN', name: 'Milan Linate', iata: 'LIN', says: ['linate'] }] },
];

const norm = (s: unknown) => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
const has = (t: string, w: string) => t.includes(` ${w} `);

/**
 * What the customer wrote for a place → the port / airport they named exactly (`named`), or the choices when they named only a
 * city with several for this mode (`choices`), or null when this city needs no choice (the normal lookup carries on).
 */
export function portChoices(said: unknown, mode: string | null | undefined): { named?: PortChoice; choices?: PortChoice[] } | null {
  const t = norm(said);
  const kind = mode === 'air' ? 'air' : mode === 'sea_fcl' || mode === 'sea_lcl' ? 'sea' : null;
  if (!kind || !t.trim()) return null;
  for (const p of PLACES) {
    const list = p[kind];
    if (!list || list.length < 2) continue;
    const named = list.find((o) => (o.says ?? []).some((w) => has(t, w)));
    if (named) return { named };
    if (p.words.some((w) => has(t, w))) return { choices: list };
  }
  return null;
}
