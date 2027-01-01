import { useState } from "react";
import { LANGS, type Lang, lang, tr } from "@/i18n/lang";

/** The user guide: short chapters for someone who has never seen the app. Written in English like the rest; the other
 *  languages are in src/i18n/texts. [Name] is drawn as a button and has to be the name the button has in the app. */
type Step = string;
export const CHAPTERS: { title: string; lead: string; steps: Step[] }[] = [
  {
    title: "What is Cab Card?",
    lead: "A small panel in the cab and this app on your phone. Together they keep the height of your trailer in front of you.",
    steps: [
      "The panel always shows the height and the number of the trailer. It goes on showing them when the phone is not there.",
      "The app sends the height to the panel over Bluetooth. It also shows road closures, the weather and your working time.",
      "The app works without a panel too: then you see the height on the phone.",
      "The big picture on the main page changes by itself. The buttons under it pick what it shows: [Height] [Roads] [Weather] [Time]",
      "A tap on the big picture opens what belongs to it. For example with the height on it you can enter a trailer.",
    ],
  },
  {
    title: "First steps",
    lead: "Needed once, about 5 minutes. Do it while parked.",
    steps: [
      "Plug the panel in and stay near it with the phone.",
      "On an Android phone use the app in Chrome. On an iPhone use it in the free Bluefy app, because Safari cannot use Bluetooth.",
      "Press [Setup guide] under these lines. It leads you through step by step and connects the panel.",
      "It asks for the team code. You get it from the person who gave you the panel. With it you see the trailers of the others.",
      "Look at the Bluetooth icon at the top of the main page. Green: connected. With a ! on it: not connected, tap it.",
    ],
  },
  {
    title: "Height and trailer",
    lead: "Do this every time you pick up another trailer, before you drive off.",
    steps: [
      "Tap [Height], then the big picture.",
      "Type the number of the trailer. If the app knows it, the height appears by itself.",
      "If it is a new trailer, read the height on the trailer's own sign and choose it: first the feet, then the inches. 13'10\" means 13 feet 10 inches.",
      "Without a trailer tap [No trailer]. The panel then shows SOLO and the height of the truck.",
      "The app remembers the height of each truck by its registration. To correct it: [Settings] [Truck height].",
      "Press [OK]. The panel changes only now.",
      "Look at the panel: is the number right, and is the height the same as on the trailer's sign? Only then drive off.",
    ],
  },
  {
    title: "Trailer list and team",
    lead: "Everyone with the same team code uses one list of trailers.",
    steps: [
      "A new trailer gets into the list by itself when you send it. The others see it too.",
      "To correct a wrong height: [Settings] [Trailer list], then [Change] next to the trailer.",
      "Take care: what you change here changes for everyone in the team.",
      "To invite another driver: [Settings] [Invite a driver]. They read the code with the phone's camera.",
    ],
  },
  {
    title: "Roads and map",
    lead: "Draw your usual route once and save it. Afterwards you only pick it from the list.",
    steps: [
      "Send the height of the trailer first. The route is made for that height.",
      "Tap [Roads], then the big picture, then [+ New route].",
      "Type the address or postcode where you start and where you go, then press [Draw route].",
      "Look through the whole route on the map. Red: not allowed for trucks there. Amber: the London night limit, only with a permit.",
      "If you want to go another way, press [Draw my way] and tap the roads one after the other.",
      "Press [Save]. From then on it is in your list of routes.",
      "With a higher trailer draw it again. The app warns you if the route was made for a lower one.",
    ],
  },
  {
    title: "Closures and warnings",
    lead: "While the app is open, it watches the closures on the chosen route.",
    steps: [
      "Tap the route you are going to drive in the list under [Roads].",
      "If you leave later, set the time at Leaving. Then it looks at the closures of that time.",
      "If something is closed, press [Find a way round]. You can save the other way as a spare.",
      "It watches motorways, main A roads and London. Smaller roads are not watched.",
      "\"No known closure\" does not mean that the road is surely open. It only means that nothing was reported.",
      "If you find a low branch or a tight turn, mark it on the map with [Add warning]. The team sees it too.",
    ],
  },
  {
    title: "Time and breaks",
    lead: "Your own log, like a notebook. It does not replace the tacho.",
    steps: [
      "Tap [Time], then the big picture.",
      "When you begin, press [Start shift]. When you finish, press [End shift].",
      "When you stop for a break, press [Start break], and [End break] when you go on.",
      "The big number shows by when the next break is needed.",
      "If you forgot something, press [Write a line]. To correct a line, tap it.",
      "The earlier days are under [Calendar], the main rules under [Rules].",
      "The log is only on this phone. If you delete the app or the browser's data, it is gone.",
    ],
  },
  {
    title: "Driver card and truck",
    lead: "Not needed for the rest. It makes the log more exact.",
    steps: [
      "Download your driver card with the app you use for it, and save the file on the phone.",
      "In Cab Card tap [Time], the big picture, [Calendar], then [Open card file].",
      "The times of the card count from then on. With [Use my times] you can go back to your own.",
      "Press [Add unit] to write in the registration of your truck. With the date of the last inspection the app tells you when the next service comes.",
    ],
  },
  {
    title: "Weather",
    lead: "The weather where you are, now and in the next hours.",
    steps: [
      "Tap [Weather]. The phone asks whether the app may see your location: allow it.",
      "The number at the bottom is the strongest wind, in miles per hour. On black it is 40 or more: take care, above all with an empty or high trailer.",
      "To refresh it, tap the big picture.",
    ],
  },
  {
    title: "Light",
    lead: "Only for a panel that has a light built in.",
    steps: [
      "The lamp icon at the top switches it on and off. If it is grey, the panel has no light or is not connected.",
      "The colour, the brightness and the timer are under [Light].",
      "The timer can switch it at a set time, or at sunset and sunrise. It works with the app closed too.",
    ],
  },
  {
    title: "Buttons on the panel",
    lead: "You can do without them. The important things are done from the phone.",
    steps: [
      "Middle button, short press: shows a QR code for a minute. Another driver can open the app with it.",
      "Middle button, held up or down for 2 seconds: turns the picture upside down, if the panel is mounted the other way.",
      "Upper button: light on and off. Held: changes the brightness.",
      "Lower button: shows the panel's own data for 20 seconds.",
    ],
  },
  {
    title: "If something does not work",
    lead: "Only try these while parked.",
    steps: [
      "The panel does not connect: check that it has power and that Bluetooth is on in the phone. Then tap the Bluetooth icon.",
      "Still nothing: another phone may be connected to it. Close Cab Card on that one.",
      "\"NOT SENT\": the old height is still on the panel. Connect the panel, then press [OK] again.",
      "\"NOT checked\": there is no signal or no answer. The app does not know then whether the road is open.",
      "The page is empty or stuck: close the app and open it again.",
    ],
  },
];

/** What everybody has to know before using it. Plain words, not checked by a lawyer. */
const MUST = [
  "The app, the map and the panel are only a help. They can be wrong, and they can be missing bridges, closures or limits.",
  "Check the height on the trailer's own sign before you drive off.",
  "On the road the road sign decides, for your hours the tacho and the law. Never the app.",
  "Do not use the phone while driving.",
  "You are responsible for the vehicle and for the way you choose. The makers of the app accept no responsibility for damage, fines or delays that come from using it.",
];

/** A text with [Name] in it, drawn as buttons. */
function Words({ text }: { text: string }) {
  return (
    <div translate="no">
      {tr(text)
        .split(/(\[[^\]]+\])/)
        .map((part, i) => (part.startsWith("[") ? <kbd key={i} translate="no">{part.slice(1, -1)}</kbd> : part))}
    </div>
  );
}

export function Important() {
  return (
    <section className="important">
      <h3>Important</h3>
      <ul>
        {MUST.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    </section>
  );
}

export function Chapter({ n, onSetup, onNext }: { n: number; onSetup: () => void; /** Turns to the next chapter. */ onNext: () => void }) {
  const { title, lead, steps } = CHAPTERS[n];
  return (
    <section className="guide book">
      <p>{lead}</p>
      <ol>
        {steps.map((step, i) => (
          <li key={i}>
            <b>{i + 1}</b>
            <Words text={step} />
          </li>
        ))}
      </ol>
      {title === "First steps" ? (
        <button type="button" className="solid" onClick={onSetup}>
          Setup guide
        </button>
      ) : null}
      {n < CHAPTERS.length - 1 ? (
        <button type="button" className="ghost" onClick={onNext}>
          {`${tr("Next")}: ${tr(CHAPTERS[n + 1].title)}`}
        </button>
      ) : null}
    </section>
  );
}

const KEY = "cab-read-v1";
/** True until the driver has pressed the button under the warning on this phone. */
export const mustRead = () => {
  try {
    return localStorage.getItem(KEY) === null;
  } catch {
    return false;
  }
};

/** Shown once, before the app is used for the first time. The language can be chosen here, so that everyone can read it. */
export function FirstNotice({ onLang, onDone }: { onLang: (l: Lang) => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="first-notice" role="dialog" aria-label="Important">
      <div className="chips">
        {LANGS.map((l) => (
          <button key={l.code} type="button" lang={l.code} translate="no" className={l.code === lang() ? "chip on" : "chip"} onClick={() => onLang(l.code)}>
            {l.name}
          </button>
        ))}
      </div>
      <Important />
      <button
        type="button"
        className="solid"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          try {
            localStorage.setItem(KEY, new Date().toISOString());
          } catch {
            /* no room: it is shown again next time */
          }
          onDone();
        }}
      >
        I have read it
      </button>
    </div>
  );
}
