/** The user guide: short chapters, each a few steps. Written in English like the rest; the other languages are in src/i18n/texts. */
export const CHAPTERS: { title: string; steps: string[] }[] = [
  {
    title: "First steps",
    steps: [
      "Plug the panel in and stay near it with the phone.",
      "Open the setup guide below. It connects the panel and asks for the team code.",
      "Look at the Bluetooth icon at the top of the main page. Green: the panel is connected. With a ! it is not.",
      "The buttons under the big picture turn the picture. A tap on the picture opens its menu.",
    ],
  },
  {
    title: "Height and trailer",
    steps: [
      "Tap the Height button, then the big picture.",
      "Type the trailer number. If the trailer is in the list, its height comes by itself.",
      "If it is a new trailer, choose the feet and the inches from the trailer's own sign. Without a trailer tap No trailer.",
      "Press OK. The height on the panel changes only then.",
      "Before you drive off, check that the panel shows the right height.",
      "If a height in the list is wrong, correct it in Settings, Trailer list.",
    ],
  },
  {
    title: "Roads and map",
    steps: [
      "Send the trailer height first. The route is drawn for that height.",
      "Tap the Roads button, then the picture, then New route.",
      "Type where you start and where you go, then press Draw route.",
      "Look through the route. Red is a part that is not allowed for your truck. Save it when it is good.",
      "From then on the app watches the closures on the chosen route while it is open.",
      "If something is closed, Find a way round looks for another way.",
      "Not every bridge and closure is in the app. The road sign always decides.",
    ],
  },
  {
    title: "Time and breaks",
    steps: [
      "Tap the Time button, then the picture.",
      "Press Start shift when you begin, and End shift when you finish.",
      "Press Start break and End break. The picture shows by when you need the next break.",
      "Write a line adds driving, a note or another unit afterwards. Tap a line to correct it.",
      "Under Calendar you can open your driver card file. Its times then count instead of the typed ones.",
      "The log is kept only on this phone. Do not delete the app or its data in the browser.",
      "The app is a help. The tacho and the rules decide.",
    ],
  },
  {
    title: "Weather",
    steps: [
      "Tap the Weather button. You see the weather now and in the next hours.",
      "The bottom number is the strongest wind in miles per hour. On black it is 40 or more: take care with a high or empty trailer.",
      "Tap the picture to refresh the place and the weather. The phone must allow the location for it.",
    ],
  },
  {
    title: "Light",
    steps: [
      "The lamp icon at the top switches the panel's light on and off. Grey: this panel has no light, or it is not connected.",
      "The Light button opens the colour, the brightness and the timer.",
      "The timer can go by the clock or by sunset and sunrise. It works with the app closed too.",
    ],
  },
  {
    title: "Buttons on the panel",
    steps: [
      "Press the middle button: a QR code shows for a minute. Another driver can open the app with it.",
      "Hold the middle button up or down for 2 seconds: the picture turns upside down.",
      "The upper button switches the light. Hold it to change the brightness.",
      "The lower button shows the panel's own data for 20 seconds.",
    ],
  },
  {
    title: "If something does not work",
    steps: [
      "The panel does not connect: check that it has power and the phone's Bluetooth is on, then tap the Bluetooth icon.",
      "NOT SENT: the height on the panel has not changed. Connect the panel, then press OK again.",
      "Another phone may be connected to the panel. Close Cab Card on that phone.",
      "Closures NOT checked: there is no signal or no answer. Do not take it as an open road.",
      "The page stays empty: close the app and open it again.",
    ],
  },
];

export function Chapter({ n, onSetup }: { n: number; onSetup: () => void }) {
  return (
    <section className="guide">
      <ol>
        {CHAPTERS[n].steps.map((step, i) => (
          <li key={i}>
            <b>{i + 1}</b>
            <div>{step}</div>
          </li>
        ))}
      </ol>
      {n === 0 ? (
        <button type="button" className="solid" onClick={onSetup}>
          Setup guide
        </button>
      ) : null}
    </section>
  );
}
