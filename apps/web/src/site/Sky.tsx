/** The ringed planet behind the crew. */
export const Sky = () => (
  <svg className="sky" viewBox="0 0 1000 620" aria-hidden="true">
    <defs>
      <radialGradient id="pl-a" cx=".78" cy=".42" r=".82">
        <stop offset="0" stopColor="#ffe6b8" />
        <stop offset=".16" stopColor="#f3a552" />
        <stop offset=".38" stopColor="#b9541f" />
        <stop offset=".64" stopColor="#4b1d0c" />
        <stop offset="1" stopColor="#190904" />
      </radialGradient>
      <linearGradient id="pl-b">
        <stop offset="0" stopColor="#5b2b16" />
        <stop offset=".45" stopColor="#b9774a" />
        <stop offset="1" stopColor="#ffdcab" />
      </linearGradient>
      <clipPath id="pl-c">
        <circle r="226" />
      </clipPath>
    </defs>
    <g fill="#ffe9cf">
      <circle cx="60" cy="90" r="1.6" />
      <circle cx="150" cy="210" r="1.2" opacity=".6" />
      <circle cx="118" cy="372" r="1.8" opacity=".8" />
      <circle cx="236" cy="66" r="1.3" opacity=".7" />
      <circle cx="292" cy="298" r="1.2" opacity=".5" />
      <circle cx="330" cy="140" r="1.9" />
      <circle cx="402" cy="52" r="1.2" opacity=".6" />
      <circle cx="206" cy="470" r="1.4" opacity=".7" />
      <circle cx="905" cy="70" r="1.8" />
      <circle cx="956" cy="240" r="1.3" opacity=".7" />
      <circle cx="880" cy="440" r="1.6" opacity=".8" />
      <circle cx="770" cy="42" r="1.2" opacity=".6" />
      <circle cx="940" cy="540" r="1.3" opacity=".6" />
      <circle cx="20" cy="300" r="1.3" opacity=".6" />
    </g>
    <g transform="translate(640 292) rotate(-21)">
      <path
        d="M-470 0A470 82 0 0 1 470 0H352A352 56 0 0 0-352 0Z"
        fill="url(#pl-b)"
        opacity=".75"
      />
      <circle r="226" fill="url(#pl-a)" />
      <g clipPath="url(#pl-c)" fill="none" strokeWidth="15">
        <path d="M-240-96Q0-58 240-96" stroke="#ffd9a0" opacity=".1" />
        <path d="M-240-44Q0-4 240-44" stroke="#6e2a10" opacity=".35" />
        <path
          d="M-240 74Q0 122 240 74"
          stroke="#ffcf8f"
          opacity=".14"
          strokeWidth="24"
        />
        <path d="M-240 128Q0 176 240 128" stroke="#5a200c" opacity=".35" />
        <path
          d="M-352-34A352 56 0 0 0 352-34"
          stroke="#120502"
          opacity=".5"
          strokeWidth="34"
        />
      </g>
      <path
        d="M-470 0A470 82 0 0 0 470 0H352A352 56 0 0 1-352 0Z"
        fill="url(#pl-b)"
      />
      <path
        d="M-338 0A338 52 0 0 0 338 0H318A318 47 0 0 1-318 0Z"
        fill="url(#pl-b)"
        opacity=".6"
      />
      <path
        d="M-430 0A430 74 0 0 0 430 0"
        fill="none"
        stroke="#3a170a"
        strokeWidth="2.5"
        opacity=".55"
      />
    </g>
  </svg>
);
