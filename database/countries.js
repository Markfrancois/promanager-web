// 211 nationer (samme som FIFAs medlemmer). Bruges til spillernes nationalitet
// og landsholdene. Kontinent følger fodboldforbundet (UEFA = Europa, AFC = Asien
// osv.), undtagen Australien, som er sat i Oceanien.
const GROUPS = {
    Europa: `ALB Albanien|AND Andorra|ARM Armenien|AUT Østrig|AZE Aserbajdsjan|BLR Hviderusland|BEL Belgien|BIH Bosnien-Hercegovina|BUL Bulgarien|CRO Kroatien|CYP Cypern|CZE Tjekkiet|DEN Danmark|ENG England|EST Estland|FRO Færøerne|FIN Finland|FRA Frankrig|GEO Georgien|GER Tyskland|GIB Gibraltar|GRE Grækenland|HUN Ungarn|ISL Island|ISR Israel|ITA Italien|KAZ Kasakhstan|KVX Kosovo|LVA Letland|LIE Liechtenstein|LTU Litauen|LUX Luxembourg|MLT Malta|MDA Moldova|MNE Montenegro|NED Holland|MKD Nordmakedonien|NIR Nordirland|NOR Norge|POL Polen|POR Portugal|IRL Irland|ROU Rumænien|RUS Rusland|SMR San Marino|SCO Skotland|SRB Serbien|SVK Slovakiet|SVN Slovenien|ESP Spanien|SWE Sverige|SUI Schweiz|TUR Tyrkiet|UKR Ukraine|WAL Wales`,
    Sydamerika: `ARG Argentina|BOL Bolivia|BRA Brasilien|CHI Chile|COL Colombia|ECU Ecuador|PAR Paraguay|PER Peru|URU Uruguay|VEN Venezuela`,
    Nordamerika: `AIA Anguilla|ATG Antigua og Barbuda|ARU Aruba|BAH Bahamas|BRB Barbados|BLZ Belize|BER Bermuda|IVB Britiske Jomfruøer|CAN Canada|CAY Caymanøerne|CRC Costa Rica|CUB Cuba|CUW Curaçao|DMA Dominica|DOM Dominikanske Republik|SLV El Salvador|GRN Grenada|GUA Guatemala|GUY Guyana|HAI Haiti|HON Honduras|JAM Jamaica|MEX Mexico|MSR Montserrat|NCA Nicaragua|PAN Panama|PUR Puerto Rico|SKN Saint Kitts og Nevis|LCA Saint Lucia|VIN Saint Vincent og Grenadinerne|SUR Surinam|TRI Trinidad og Tobago|TCA Turks- og Caicosøerne|USA USA|VIR Amerikanske Jomfruøer`,
    Afrika: `ALG Algeriet|ANG Angola|BEN Benin|BOT Botswana|BFA Burkina Faso|BDI Burundi|CMR Cameroun|CPV Kap Verde|CTA Centralafrikanske Republik|CHA Tchad|COM Comorerne|CGO Congo|COD DR Congo|CIV Elfenbenskysten|DJI Djibouti|EGY Egypten|EQG Ækvatorialguinea|ERI Eritrea|SWZ Eswatini|ETH Etiopien|GAB Gabon|GAM Gambia|GHA Ghana|GUI Guinea|GNB Guinea-Bissau|KEN Kenya|LES Lesotho|LBR Liberia|LBY Libyen|MAD Madagaskar|MWI Malawi|MLI Mali|MTN Mauretanien|MRI Mauritius|MAR Marokko|MOZ Mozambique|NAM Namibia|NIG Niger|NGA Nigeria|RWA Rwanda|STP São Tomé og Príncipe|SEN Senegal|SEY Seychellerne|SLE Sierra Leone|SOM Somalia|RSA Sydafrika|SSD Sydsudan|SDN Sudan|TAN Tanzania|TOG Togo|TUN Tunesien|UGA Uganda|ZAM Zambia|ZIM Zimbabwe`,
    Asien: `AFG Afghanistan|BHR Bahrain|BAN Bangladesh|BHU Bhutan|BRU Brunei|CAM Cambodja|CHN Kina|TPE Taiwan|GUM Guam|HKG Hongkong|IND Indien|IDN Indonesien|IRN Iran|IRQ Irak|JPN Japan|JOR Jordan|PRK Nordkorea|KOR Sydkorea|KUW Kuwait|KGZ Kirgisistan|LAO Laos|LBN Libanon|MAC Macao|MAS Malaysia|MDV Maldiverne|MNG Mongoliet|MYA Myanmar|NEP Nepal|OMA Oman|PAK Pakistan|PLE Palæstina|PHI Filippinerne|QAT Qatar|KSA Saudi-Arabien|SIN Singapore|SRI Sri Lanka|SYR Syrien|TJK Tadsjikistan|THA Thailand|TLS Østtimor|TKM Turkmenistan|UAE Forenede Arabiske Emirater|UZB Usbekistan|VIE Vietnam|YEM Yemen`,
    Oceanien: `AUS Australien|NZL New Zealand|FIJ Fiji|PNG Papua Ny Guinea|SOL Salomonøerne|VAN Vanuatu|NCL Ny Kaledonien|TAH Tahiti|SAM Samoa|TGA Tonga|COK Cookøerne|ASA Amerikansk Samoa`
};

export const ALL_COUNTRIES = Object.entries(GROUPS).flatMap(([continent, list]) =>
    list.split('|').map(item => {
        const i = item.indexOf(' ');
        return { code: item.slice(0, i), name: item.slice(i + 1), continent };
    })
);

// De 14 spilbare klub-nationer: topliga, national pokalturnering og loft for antal divisioner
export const PLAYABLE = {
    DEN: ['Superligaen', 'Landspokalturnering', 11],
    ENG: ['Premier League', 'FA Cup', 11],
    FRA: ['Ligue 1', 'Coupe de France', 10],
    NED: ['Eredivisie', 'KNVB Cup', 10],
    ITA: ['Serie A', 'Coppa Italia', 10],
    NOR: ['Eliteserien', 'Norgesmesterskapet (NM)', 10],
    POR: ['Primeira Liga', 'Taça de Portugal', 10],
    SCO: ['Scottish Premiership', 'Scottish Cup', 10],
    ESP: ['La Liga', 'Copa del Rey', 10],
    SWE: ['Allsvenskan', 'Svenska Cupen', 10],
    GER: ['Bundesliga', 'DFB-Pokal', 10],
    ARG: ['Primera División', 'Copa Argentina', 10],
    BRA: ['Série A', 'Copa do Brasil', 10],
    USA: ['Major League Soccer', 'U.S. Open Cup', 10]
};
