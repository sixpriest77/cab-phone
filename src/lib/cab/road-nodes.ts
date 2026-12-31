/**
 * The junctions of the main roads, in order along each road, so the driver taps where they join and leave.
 * Taken from the junction tables of the Wikipedia page of each road (read 2026-12-31). The roads a junction meets
 * are only there to help recognise it. Written as "junction=what it meets", separated by "|".
 * A place with no junction number is named by the road it meets: "M69", or "A47 Dodwells" when that road is met twice.
 */
import type { Dir } from "./route.ts";

type Row = {
  /** The direction of travel when going down this list. */
  up: Dir;
  /** Another word the road signs use for the same direction, on roads that bend. */
  also?: Dir;
  /** The road is a circle: its last junction is next to the first. */
  ring?: boolean;
  nodes: string;
  /** Streets and boroughs the road runs through, as a stretch: "Newham Way=A1011>A406". Drawn wide on purpose: they
   *  are only used to rule an event out, or in when the whole of it lies on the trip. */
  areas?: string;
};

export type RoadNode = { id: string; meets: string; pos: number };
export type RoadInfo = { road: string; up: Dir; also?: Dir; ring: boolean; nodes: RoadNode[]; areas: { name: string; span: [number, number] }[] };

const ROWS: Record<string, Row> = {
  M1: {
    up: "N",
    nodes:
      "J1=A406|J2=A1|J4=A41|J5=A41|J6=A405|J6A=M25|J7=A414|J8=A414|J9=A5183|J10=A1081|J11=A505|J11A=A5|J12=A5120|J13=A421|J14=A509|J15=A45 A508|J15A=A43|J16=A4500|J17=M45|J18=A5 A428|J19=M6 A14|J20=A4303|J21=M69 A5460|J21A=A46|J22=A50 A511|J23=A512|J23A=A42 A453|J24=A453 A50|J24A=A50|J25=A52|J26=A610|J27=A608|J28=A38|J29=A617|J29A=A6192|J30=A616 A619|J31=A57|J32=M18|J33=A630|J34=A6109 A6178|J35=A629|J35A=A616|J36=A61|J37=A628|J38=A637|J39=A636|J40=A638|J41=A650|J42=M62|J43=M621|J44=A639|J45=A63|J46=A6120 A63|J47=A656 A642|A1(M)=end",
  },
  M3: {
    up: "W",
    also: "S",
    nodes: "J1=A308|J2=M25|J3=A322|J4=A331|J4A=A327|J5=A287|J6=A339 A33|J7=A30|J8=A303|J9=A34|J10=A31|J11=A3090|J12=A335|J13=A335|J14=M27",
  },
  M4: {
    up: "W",
    nodes:
      "J1=A4|J2=A406 A4|J3=A312|J4=A408|J4B=M25|J5=A4|J6=A355|J7=A4|J8=A404(M) A308(M)|J10=A329(M)|J11=A33|J12=A4|J13=A34|J14=A338|J15=A419 A346|J16=A3102|J17=A350 A429|J18=A46|J19=M32|J20=M5|J21=M48|J22=M49|J23=M48|J23A=A4810|J24=A48 A449|J25=B4596|J25A=A4042|J26=A4051|J27=B4591|J28=A48 A467|J29=A48(M)|J30=A4232|J32=A470|J33=A4232|J34=A4119|J35=A473|J36=A4061|J37=A4229|J38=A48|J39=Groes|J40=A4107|J41=A48|J42=A483|J43=A465|J44=A48|J45=A4067|J46=B4489|J47=A483|J48=A4138|J49=A48",
  },
  M5: {
    up: "S",
    nodes:
      "M6=M6 J8|J1=A41|J2=A4123|J3=A456|J4=A38 A491|J4A=M42|J5=A38|J6=A449 A4538|J7=A44|J8=M50|J9=A438 A46|J10=A4019|J11=A40|J11A=A417|J12=A38|J13=A419|J14=B4509|J15=M4|J16=A38|J17=A4018|J18=A4 A403|J18A=M49|J19=A369|J20=B3133|J21=A370|J22=A38|J23=A39|J24=A38|J25=A358|J26=A38|J27=A361|J28=A373|J29=A30|J30=A376 A379|J31=A30 A38",
  },
  M6: {
    up: "N",
    nodes:
      "M1 J19=M1 A14|J1=A426|J2=M69 A46|J3=A444|J3A=M6 Toll M42|J4=A446 M42|J4A=M42|J5=A452|J6=A38(M) A38|J7=A34|J8=M5|J9=A461|J10=A454|J10A=M54|J11=A460|J11A=M6 Toll|J12=A5|J13=A449|J14=A34|J15=A500|J16=A500|J17=A534|J18=A54|J19=A556|J20=M56 A50|J21=A57|J21A=M62|J22=A49 A579|J23=A580|J24=A58|J25=A49|J26=M58|J27=A5209|J28=A49|J29=M65|J30=M61|J31=A59|J31A=B6242|J32=M55 A6|J33=A6|J34=A683|J35=A601(M)|J36=A590 A65|J37=A684|J38=A685|J39=A6|J40=A66|J41=B5305|J42=A6|J43=A69|J44=A7 A689|J45=A6071",
  },
  M11: {
    up: "N",
    nodes: "J4=A406|J5=A1168|J6=M25|J7=A414|J7A=A1025|J8=A120|J8A=A120|J9=A11|J9A=A1301|J10=A505|J11=A10|J12=A603|J13=A1303|J14=A14",
  },
  M18: { up: "N", nodes: "M1 J32=M1|J1=A631|J2=A1(M)|J3=A6182|J4=A630|J5=M180|J6=A614|J7=M62" },
  M20: { up: "E", nodes: "J1=M25 A20|J2=A20 A227|J3=M26|J4=A228|J5=A20|J6=A229|J7=A249|J8=A20|J9=A20 A28|J10=A292|J10A=A2070|J11=B2068 A261|J11A=Channel Tunnel|J12=A20|J13=A20" },
  M25: {
    up: "CW",
    ring: true,
    nodes:
      "J1A=A206|J1B=A225|J2=A2|J3=M20 A20|J4=A21|J5=A21 M26|J6=A22|J7=M23|J8=A217|J9=A243|J10=A3|J11=A317 A320|J12=M3|J13=A30|J14=A3113|J15=M4|J16=M40|J17=A412|J18=A404|J19=A41|J20=A41|J21=M1|J21A=A405|J22=A1081|J23=A1(M) A1|J24=A111|J25=A10|J26=A121|J27=M11|J28=A12|J29=A127|J30=A13|J31=A1306",
  },
  M40: {
    up: "W",
    also: "N",
    nodes: "J1=A40|J1A=M25|J2=A355|J3=A40|J4=A404|J5=A40|J6=B4009|J7=A329|J8=A40|J8A=A418|J9=A34 A41|J10=A43|J11=A422|J12=B4451|J13=A452|J14=A452|J15=A46 A429|J16=A3400|M42=M42 J3A",
  },
  M42: {
    up: "N",
    also: "E",
    nodes: "M5=M5 J4A|J1=A38|J2=A441|J3=A435|J3A=M40|J4=A34|J5=A41|J5A=A4545|J6=A45|J7=M6|J7A=M6|J8=M6|J9=A446 M6 Toll|J10=A5|J11=A444",
  },
  M60: {
    up: "CW",
    ring: true,
    nodes:
      "J1=A5145|J2=A560|J3=A34|J4=M56|J5=A5103|J6=A6144|J7=A56|J8=A6144|J9=A6144|J10=B5158|J11=A57|J12=M62 M602|J13=A572|J14=A580|J15=M61|J16=A666|J17=A56|J18=M62 M66|J19=A576|J20=A664|J21=A663|J22=A62|J23=A635|J24=M67 A57|J25=A560|J26=A560|J27=A560",
  },
  M62: {
    up: "E",
    nodes:
      "J4=A5080|J5=A5080|J6=M57|J7=A57 A570|J8=Burtonwood|J9=A49|J10=M6|J11=A574|J12=M60 M602|J18=M60 M66|J19=A6046|J20=A627(M)|J21=A640|J22=A672|J23=A640|J24=A629 A643|J25=A644|J26=M606 A58|J27=M621 A62|J28=A650 A653|J29=M1|J30=A642|J31=A655|J32=A639|J32A=A1(M)|J33=A162|J34=A19|J35=M18|J36=A614|J37=A614|J38=A63",
  },
  M69: { up: "N", nodes: "M6 J2=M6 A46|J1=A5|J2=B4669|M1 J21=M1" },
  M180: { up: "E", nodes: "M18=M18 J5|J1=A18|J2=A161|J3=M181|J4=A15 A18|J5=A15 A180" },
  "A1(M)": {
    up: "N",
    nodes:
      "J1=M25|J2=A1001|J3=A414 A1001|J4=A414|J6=A1000|J7=A602|J8=A602|J9=A505|J10=A507|J14=A1307|J15=B1043|J16=A15|J17=A1139 A605|J34=A614|J35=M18|J36=A630|J37=A635|J38=A638|J40=A162 A645|J41=M62|J42=A63|J43=M1|J44=A64|J45=A659|J46=B1224|J47=A59|J48=A6055|J49=A168|J50=A61|J51=A684|J52=A6136|J53=A66|J56=B6275|J57=A66(M)|J58=A68|J59=A167|J60=A689|J61=A688|J62=A690|J63=A693|J64=A195|J65=A194(M)",
  },
  A1: {
    up: "N",
    nodes:
      "A5109=Mill Hill|A411=Stirling Corner|M25=A1(M) starts|A507=A1(M) J10|A6001=Biggleswade|A603=Sandy|A421=Black Cat|A428=St Neots|B645=St Neots|B661=Buckden|A14=Brampton Hut|A605=A1(M) J17|A47=Wansford|A6121=Stamford|A606=Stamford|B668=Stretton|A151=Colsterworth|A607=Grantham|A52=Barrowby|B1174=Gonerby Moor|A46=Newark A17|A57 Markham Moor=A638|A57 Apleyhead=A614|A620=Retford|A614 Blyth=A1(M) J34|A639=Barnsdale Bar|A162=A645",
  },
  A5: {
    up: "N",
    also: "W",
    nodes:
      "M1 J11A=M1|A505=Dunstable|A4012=Hockliffe|A4146=Milton Keynes|A421=Milton Keynes|A509=Milton Keynes|A422=Milton Keynes|A508=Old Stratford|A43=Towcester|A45=Weedon|A361=Kilsby|A428=Crick M1 J18|A426=Gibbet Hill|A4303=Lutterworth|M69=M69 J1|A47 Dodwells=near Hinckley|A47 Longshoot=near Nuneaton|A444=Nuneaton|B4116=Atherstone|M42=M42 J10|A51=Tamworth|A453=Hints|M6 Toll=A38|A5127=Wall|A461=Muckley Corner|A5195=Brownhills|A452=Brownhills|A34=A460 Cannock|A4601=Cannock|M6=M6 J12|A449=Gailey|A41=Weston|A4640=Telford|A442=Telford|M54 J5=Telford|A5223=Telford|M54 J7=Wellington|A49=A53|A5064=Shrewsbury|A458=Shrewsbury",
  },
  A12: {
    up: "N",
    also: "E",
    nodes:
      "A13=Blackwall|A11=Bow A118|A106=Hackney|A114=Leytonstone|A406=Redbridge|A123=Gants Hill|A1112=Dagenham|A125=Romford|A127=Gallows Corner|J11=M25|J12=A1023|J13=B1002|J14=B1002|J15=A414|J16=B1007|J17=A130|J18=A414|A131=A138|J20A=Hatfield Peverel|J20B=Hatfield Peverel|J21=Witham|J22=Witham|J23=Kelvedon|J24=Kelvedon|J25=A120|J26=A1124|J27=A133|J28=A134|J29=A120|J30=B1029|J31=B1070|J32B=Copdock|A14=Ipswich|A1214=Martlesham|A1152=Woodbridge|A1094=Aldeburgh|A1120=Yoxford|A144=Darsham|A145=Blythburgh|A1095=Southwold|A146=Lowestoft",
  },
  A14: {
    up: "E",
    nodes:
      "M1 J19=M1 M6|J1=A5199|J2=A508|J3=A6|J4=B669|J7=A43|J8=A43|J9=A509|J10=A6|J11=A510|J12=A6116|J13=A45 A605|J14=Titchmarsh|J15=B663|J16=B660|J17=Leighton Bromswold|J18=Spaldwick|J19=Easton|J19A=Woolley|J21=A141 A1|J22=A1|J23=A1198|J24=A1307|J24A=Boxworth|J25=B1050|J31=M11 A428|J32=B1049|J33=A10|J34=B1047|J35=A1303|J36=A11|J37=A142|J38=A11|J39=B1506|J40=Higham|J41=Risby|J42=A1302|J43=A134 A143|J44=A134 A143|J45=Rougham|J46=Thurston|J47=A1088|J47A=Haughley|J49=A1308|J50=A1120|J51=A140|J52=B1113|J53=A1156|J54=Sproughton|J55=A12|J56=A137|J57=A1189|J58=A12|J59=Trimley|J60=A154|J61=A154|J62=A154",
  },
  A19: {
    up: "N",
    nodes:
      "A638=Doncaster|M62=M62 J34|A645=Eggborough|A63 Brayton=Selby|A63 Barlby=Selby|A163=Barlby|A64=York|A1237=York|A168=Thirsk|A170=Thirsk|A684=Osmotherley|A172=Ingleby Arncliffe|A67=Kirklevington|A174=Parkway|A66=Thornaby|A1046=Portrack|A139=Stockton|A1027=Stockton|A689=Wolviston|A179=Sheraton|A181=Wingate|B1320=Peterlee|A182=Easington|A1018=Seaham|A690=Sunderland|A183=Sunderland|A1231=Sunderland|A1290=Downhill Lane|A184=Testo's|A194=Lindisfarne|A185=Jarrow|A193=Howden|A1058=Silverlink|A191=Holystone|A1056=Killingworth|A189=Moor Farm|A1=Seaton Burn",
  },
  A406: {
    up: "E",
    nodes:
      "A4=Chiswick A205|A4000=Gunnersbury|A4020=Ealing Common|A40=Hanger Lane|A404=Stonebridge Park|A4088=Neasden|M1=Staples Corner A5|A41=Brent Cross|A502=Golders Green|A1=Henlys Corner A598|A1000=East Finchley|B550=Colney Hatch|A109=Hobart Corner|A1110=Bounds Green|B106=Bowes Road|A105=Palmers Green|A10=Great Cambridge|A1009=Cooks Ferry|A112=Crooked Billet|A104=Waterworks A503|M11=Charlie Brown's A1400|A12=Redbridge|A118=Ilford|A124=East Ham|A13=Beckton A1020",
    areas:
      "Hounslow=A4>A4000|Ealing=A4>A404|Brent=A40>A41|Barnet=A4088>A1110|Haringey=B550>A1009|Enfield=A109>A112|Waltham Forest=A1009>M11|Redbridge=A104>A124|Newham=A12>A13|Barking and Dagenham=A118>A13|Barking & Dagenham=A118>A13",
  },
  A13: {
    up: "E",
    nodes:
      "A11=Whitechapel|A1203=Butcher Row|A101=Rotherhithe Tunnel|A1205=Burdett Road A1261|A1206=Preston's Road|A12=Blackwall Tunnel A102|A1020=Leamouth|A1011=Canning Town|A112=Custom House|A117=East Ham|A406=Beckton|Creekmouth=Barking|A1153=Lodge Avenue A123|A1306 Goresbrook=Dagenham|A125=Elm Park|Ferry Lane=Rainham|A1306 Wennington=A1090|M25=M25 J30|A126=Thurrock|A1012=Grays|A1089=Tilbury|A128=Brentwood|A1014=Stanford-le-Hope|A176=Basildon|A132=Basildon|A130=Canvey Island|A129=Hadleigh|A1158=Southend",
    areas:
      "Commercial Road=A11>A1206|East India Dock Road=A101>A1011|Newham Way=A1020>A406|Alfreds Way=A117>A1153|Ripple Road=Creekmouth>A125|Tower Hamlets=A11>A1011|Newham=A1020>Creekmouth|Barking and Dagenham=A406>A125|Barking & Dagenham=A406>A125|Havering=A1306 Goresbrook>M25",
  },
  A50: {
    up: "W",
    nodes: "M1=M1 J24A|J1=B6540|J2=A6|J3=A514|J4=A38|J5=A516|A511=Foston|A515=Sudbury|A518=Uttoxeter|A522=Uttoxeter|A521=Blythe Bridge|A520=Meir|A500=Stoke",
  },
};

/** Position along a road. 6 < 6A < 7, 1A < 1B < 2. Junction numbers rise along the road. */
export function junctionPos(label: string): number {
  const m = label.toUpperCase().match(/^J?(\d{1,2})([A-Z])?$/);
  if (!m) return NaN;
  return Number(m[1]) * 10 + (m[2] ? m[2].charCodeAt(0) - 64 : 0);
}

const INFO: Record<string, RoadInfo> = {};
for (const [road, row] of Object.entries(ROWS)) {
  // A place without a number sits a little after the numbered junction before it.
  let last = 0;
  const nodes = row.nodes.split("|").map((part) => {
    const [id, meets] = part.split("=");
    const j = junctionPos(id);
    last = Number.isNaN(j) ? last + 0.01 : j;
    return { id, meets, pos: last };
  });
  INFO[road] = { road, up: row.up, also: row.also, ring: row.ring === true, nodes, areas: [] };
  for (const part of (row.areas ?? "").split("|").filter(Boolean)) {
    const [name, ends] = part.split("=");
    const [a, b] = ends.split(">").map((id) => nodes.find((n) => n.id === id)?.pos ?? NaN);
    INFO[road].areas.push({ name, span: [a, b] });
  }
}

export function roadInfo(road: string): RoadInfo | undefined {
  return INFO[road];
}

export const KNOWN_ROADS = Object.keys(INFO);

/** Position of a named place. A junction number the list does not have still has its place by its number. */
export function nodePos(road: string, id: string): number {
  const key = id.trim().toUpperCase();
  const node = INFO[road]?.nodes.find((n) => n.id.toUpperCase() === key);
  return node ? node.pos : junctionPos(key);
}

/** Every road number written in a text. */
export function roadsIn(text: string): string[] {
  return text.toUpperCase().match(/\bM6 TOLL\b|\b[ABM]\d+(?:\(M\))?(?![\dA-Z])/g) ?? [];
}

/** The place names of a junction, without road and junction numbers: "Hanger Lane", "Hinckley". */
export function namesOf(node: RoadNode): string[] {
  return [node.id, node.meets]
    .map((t) => t.replace(/\bM6 Toll\b|\b[ABM]\d+(?:\(M\))?|\bJ\d+[A-Z]?\b|\bnear\b/gi, " ").replace(/\s+/g, " ").trim())
    .filter((t) => t.length >= 4 && t !== "starts");
}

/** The roads a place meets, without the road itself. */
export function meetsOf(road: string, id: string): string[] {
  const node = INFO[road]?.nodes.find((n) => n.id === id);
  if (!node) return [];
  return [...new Set(roadsIn(`${node.id} ${node.meets}`))].filter((r) => r !== road);
}

/** Where this road meets another one, when that is one place only. */
export function nodeMeeting(road: string, other: string, atOther?: string): string | null {
  const nodes = INFO[road]?.nodes ?? [];
  const exact = atOther ? nodes.filter((n) => `${n.id} ${n.meets}`.toUpperCase().includes(`${other} ${atOther}`.toUpperCase())) : [];
  if (exact.length === 1) return exact[0].id;
  const hits = nodes.filter((n) => roadsIn(`${n.id} ${n.meets}`).includes(other));
  return hits.length === 1 ? hits[0].id : null;
}
