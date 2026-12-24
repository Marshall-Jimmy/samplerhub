import React from 'react';

/**
 * Hand-drawn bespoke SVG category icons (24×24 stroke system, matching LineIcon visual language).
 * Every drum / instrument / synth / FX / MIDI category has its own distinct, recognizable glyph —
 * replacing the legacy mismatched Tabler stand-ins.
 */

export type CategoryIconKey =
  | 'drums' | 'kick' | 'snare' | 'clap' | 'hihat' | 'openhat' | 'percussion' | 'rim' | 'shaker' | 'tom' | 'cymbal' | 'crash' | 'ride'
  | 'bass' | '808' | 'sub' | 'bassguitar' | 'acousticbass'
  | 'synth' | 'lead' | 'pad' | 'pluck' | 'arp' | 'chord' | 'stab' | 'wavetable'
  | 'instruments' | 'piano' | 'guitar' | 'electricguitar' | 'violin' | 'cello' | 'strings' | 'brass' | 'woodwind' | 'flute' | 'saxophone' | 'organ' | 'bell'
  | 'loops' | 'drumloop' | 'toploop' | 'loop' | 'instrumentloop'
  | 'vocals' | 'vocal' | 'vocalchop' | 'vocalloop'
  | 'fxgroup' | 'fx' | 'riser' | 'downlifter' | 'sweep' | 'impact' | 'transition' | 'oneshot' | 'ir'
  | 'midi' | 'midiloop' | 'midichord' | 'midiscale' | 'mididrum'
  | 'uncategorized' | 'all' | 'favorites' | 'recent' | 'trash' | 'user' | 'smart';

const SHAPES: Record<CategoryIconKey, React.ReactNode> = {
  drums: (
    <>
      <circle cx="11" cy="13.5" r="7.2" />
      <path d="M20.2 3.2 12.4 11" />
      <circle cx="12" cy="11.4" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  kick: (
    <>
      <circle cx="12" cy="12.2" r="8.6" />
      <circle cx="12" cy="12.2" r="2.7" />
      <path d="M5.8 19.6 4.4 21.6M18.2 19.6l1.4 2" />
    </>
  ),
  snare: (
    <>
      <ellipse cx="12" cy="7.4" rx="8" ry="2.8" />
      <path d="M4 7.4v8.3c0 1.5 3.6 2.7 8 2.7s8-1.2 8-2.7V7.4" />
      <path d="M6.8 19.3l1.4-1.6 1.7 1.7 1.7-1.7 1.7 1.7 1.7-1.7 1.4 1.6" />
      <path d="M8 21.2h8" opacity="0.6" />
    </>
  ),
  clap: (
    <>
      <g transform="rotate(-10 8.5 13.5)">
        <rect x="5.2" y="7.2" width="6.4" height="12.4" rx="2.6" />
        <path d="M7.6 7.2v4.2M9.6 7.2v4.2" opacity="0.7" />
      </g>
      <g transform="rotate(10 15.5 13.5)">
        <rect x="12.4" y="7.2" width="6.4" height="12.4" rx="2.6" />
        <path d="M14.4 7.2v4.2M16.4 7.2v4.2" opacity="0.7" />
      </g>
      <path d="M12 1.8v2.2M3.6 5.6l1.2 1.4M20.4 5.6l-1.2 1.4" />
    </>
  ),
  hihat: (
    <>
      <path d="M12 3.2v17.4M8.6 20.6h6.8" />
      <path d="M3.2 10.2 9 7h6l5.8 3.2H3.2Z" />
      <path d="M4.2 12.6h15.6L16 11.2H8l-3.8 1.4Z" />
      <circle cx="12" cy="4.2" r="0.9" />
    </>
  ),
  openhat: (
    <>
      <path d="M12 2.8v18M8.6 20.8h6.8" />
      <path d="M3.2 8.4 9 5.2h6l5.8 3.2H3.2Z" />
      <path d="M3.8 14.2h16.4l-4.6-2.4H8.4l-4.6 2.4Z" />
      <path d="M5.6 11.3h2M16.4 11.3h2" />
    </>
  ),
  percussion: (
    <>
      <path d="M3.4 7.8l.6 11.2c0 .9 1.6 1.4 3.8 1.4s3.8-.5 3.8-1.4l.6-11.2" />
      <ellipse cx="7.8" cy="7.8" rx="4.4" ry="1.8" />
      <path d="M4.2 14.5h7.2" opacity="0.55" />
      <path d="M12.4 10.6l.5 8.2c0 .8 1.3 1.2 3.3 1.2s3.3-.4 3.3-1.2l.5-8.2" />
      <ellipse cx="16.3" cy="10.6" rx="3.9" ry="1.6" />
      <path d="M13 15.8h6.6" opacity="0.55" />
    </>
  ),
  rim: (
    <>
      <path d="M3.5 17h17M3.5 13.5h6.5V17" />
      <path d="M19.8 4.2 10.5 13" />
      <path d="M6.5 9.2 8 10.8M10.2 7.2v2.3" />
    </>
  ),
  shaker: (
    <>
      <ellipse cx="10.4" cy="9.6" rx="4.8" ry="6" transform="rotate(36 10.4 9.6)" />
      <path d="M6.9 13.6 3.8 18.8" />
      <path d="M18.5 4.5 20.8 3.4M19.8 8.6h2.6M18 12.6l2.2 1.4" />
    </>
  ),
  tom: (
    <>
      <ellipse cx="12" cy="7.2" rx="7.4" ry="2.3" />
      <path d="M4.6 7.2v9.4c0 1.3 3.3 2.2 7.4 2.2s7.4-.9 7.4-2.2V7.2" />
      <path d="M5.4 18.2 4.2 21.6M12 19v2.8M18.6 18.2l1.2 3.4" />
    </>
  ),
  cymbal: (
    <>
      <path d="M2.5 14.6C6 11.2 18 11.2 21.5 14.6 17.5 16.6 6.5 16.6 2.5 14.6Z" />
      <path d="M9.2 11.7c.7-2.6 4.9-2.6 5.6 0" />
      <path d="M12 6.4v2.2" />
    </>
  ),
  crash: (
    <>
      <path d="M2.8 15.8C6.8 11 16.8 9.8 21.2 13c-4.2 4-14.2 5.6-18.4 2.8Z" />
      <path d="M8.6 12.8c1-1.8 4.4-2.3 5.8-.9" />
      <path d="M4.6 4.2 6.5 6.2M8.6 2.4v2.8M2.4 8h2.8" />
    </>
  ),
  ride: (
    <>
      <path d="M2 15.6C5.5 13.2 18.5 13.2 22 15.6 18 17.2 6 17.2 2 15.6Z" />
      <path d="M8.6 14.4c.6-2.2 5.2-2.2 5.8 0" />
      <path d="M21 4.4 15.4 9.8M16.2 6.4c1.4.2 2.4 1 2.7 2.4" />
    </>
  ),

  bass: (
    <>
      <path d="M2.5 12.5c2.2-6.8 4.6-6.8 6.8 0s4.6 6.8 6.8 0c1.2-3.6 2.6-4.8 4.9-2.6" />
      <path d="M4.5 19.8h15" opacity="0.55" />
    </>
  ),
  '808': (
    <>
      <rect x="4.2" y="3.2" width="15.6" height="17.6" rx="3" />
      <circle cx="12" cy="13.2" r="5" />
      <circle cx="12" cy="13.2" r="1.6" />
      <circle cx="12" cy="6.8" r="1" />
    </>
  ),
  sub: (
    <>
      <path d="M2.5 11.5c3-8.2 6.5-8.2 9.5 0s6.5 8.2 9.5 0" />
      <path d="M7 20h10" />
    </>
  ),
  bassguitar: (
    <>
      <path d="M10.6 10.2V2.2h2.8v8" />
      <path d="M10.6 3.3H9.2M10.6 5.2H9.2M13.4 3.3h1.4M13.4 5.2h1.4" />
      <path d="M10.2 10.2 6.6 8.4l1 3.9c-1.7 1-2.2 2.8-1.4 4.7 1.1 2.5 4.6 3.6 7.9 2.5 3.1-1 4.5-3.8 3.6-6.5-.5-1.5-1.5-2.5-2.8-3l1-3.8-3.5 1.8-2.2 1.2Z" />
      <path d="M10.2 15.6h3.4M10.2 17.8h3.4" />
    </>
  ),
  acousticbass: (
    <>
      <path d="M10.6 9.8V2.4h2.8v7.4" />
      <path d="M10 2.4h4" />
      <path d="M9.2 11.6c-2.6.4-4 2.2-4 4.3 0 2.7 2.9 4.3 6.8 4.3s6.8-1.6 6.8-4.3c0-2.1-1.4-3.9-4-4.3-.9-.2-1.5-1-1.5-1.9h-2.6c0 .9-.6 1.7-1.5 1.9Z" />
      <circle cx="12" cy="16.4" r="1.8" />
    </>
  ),

  synth: (
    <>
      <rect x="2.8" y="4" width="18.4" height="16" rx="2.2" />
      <path d="M2.8 12h18.4" />
      <circle cx="6.8" cy="8" r="1.15" />
      <circle cx="10.3" cy="8" r="1.15" />
      <circle cx="13.8" cy="8" r="1.15" />
      <circle cx="17.2" cy="8" r="1.15" />
      <path d="M7.4 12v8M12 12v8M16.6 12v8M9.8 12v3.6M14.2 12v3.6" />
    </>
  ),
  lead: <path d="M2.5 18.5 7 6l5 12.5L17 6l4.5 12.5" />,
  pad: (
    <>
      <path d="M3 7.2c3-3 6-3 9 0s6 3 9 0" />
      <path d="M3 12c3-3 6-3 9 0s6 3 9 0" />
      <path d="M3 16.8c3-3 6-3 9 0s6 3 9 0" />
    </>
  ),
  pluck: (
    <>
      <path d="M2.5 14.8h5.2l4.3-9.2 4.3 9.2h5.2" />
      <path d="M12 2.6v1.4" />
    </>
  ),
  arp: (
    <>
      <path d="M3.5 19h4.2v-3.6h4.2v-3.6h4.2V8.2h4.4" />
      <path d="M19.5 5.2V2.6l2.4-.6" />
    </>
  ),
  chord: (
    <>
      <ellipse cx="10" cy="16.4" rx="3.1" ry="2.2" transform="rotate(-20 10 16.4)" />
      <ellipse cx="10" cy="11.4" rx="3.1" ry="2.2" transform="rotate(-20 10 11.4)" />
      <ellipse cx="10" cy="6.4" rx="3.1" ry="2.2" transform="rotate(-20 10 6.4)" />
      <path d="M12.8 15.4V3.4" />
    </>
  ),
  stab: (
    <>
      <path d="M2.8 18.5h3.4l2.2-6 2.6 8.5 3-13 2.6 10.5h4.6" />
      <path d="M7 3.2l.9 1.8M17.5 3.2l-.9 1.8M12.4 1.8v2" />
    </>
  ),
  wavetable: (
    <>
      <path d="M4 7.5c2.2-2.2 4.2-2.2 6 0s3.8 2.2 6 0 2.5-1.5 4 0" />
      <path d="M4 12c2.2-2.2 4.2-2.2 6 0s3.8 2.2 6 0 2.5-1.5 4 0" />
      <path d="M4 16.5c2.2-2.2 4.2-2.2 6 0s3.8 2.2 6 0 2.5-1.5 4 0" />
      <path d="M4 5.5v13M20 5.5v13" opacity="0.45" />
    </>
  ),

  instruments: (
    <>
      <path d="M9.8 10.2V3.4l7-1.4v6.8" />
      <circle cx="8" cy="10.6" r="2.1" />
      <circle cx="15" cy="9.2" r="2.1" />
      <path d="M3 14h18v5.2c0 .8-.6 1.4-1.4 1.4H4.4c-.8 0-1.4-.6-1.4-1.4V14Z" />
      <path d="M6.2 14v6.6M9.5 14v6.6M12.8 14v6.6M16.1 14v6.6" opacity="0.65" />
    </>
  ),
  piano: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M5.25 4.5v15M7.5 4.5v15M9.75 4.5v15M12 4.5v15M14.25 4.5v15M16.5 4.5v15" opacity="0.65" />
      <g fill="currentColor" stroke="none">
        <rect x="4.45" y="4.5" width="1.6" height="6.2" />
        <rect x="6.7" y="4.5" width="1.6" height="6.2" />
        <rect x="11.2" y="4.5" width="1.6" height="6.2" />
        <rect x="13.45" y="4.5" width="1.6" height="6.2" />
        <rect x="15.7" y="4.5" width="1.6" height="6.2" />
      </g>
    </>
  ),
  guitar: (
    <>
      <path d="M10.2 11.6V4.2h3.6v7.4" />
      <path d="M9.6 4.2V2.6h4.8v1.6" />
      <path d="M9.2 11.6c-2.6.4-4 2.2-4 4.3 0 2.7 2.9 4.3 6.8 4.3s6.8-1.6 6.8-4.3c0-2.1-1.4-3.9-4-4.3-.9-.2-1.5-1-1.5-1.9h-2.6c0 .9-.6 1.7-1.5 1.9Z" />
      <circle cx="12" cy="16.2" r="1.8" />
    </>
  ),
  electricguitar: (
    <g transform="rotate(-32 12 12)">
      <path d="M10.8 12V2.4h2.4V12" />
      <path d="M10.2 2.4h3.6" />
      <path d="M10.6 12.2 6.2 9l1.8 5.4c-1.8 1.3-2.4 3.6-.8 5 2 1.9 7.6 1.9 9.6 0 1.6-1.4 1-3.7-.8-5l1.8-5.4-4.4 3.2h-2.8Z" />
      <path d="M10.4 14.6h3.2M10.4 17h3.2" />
    </g>
  ),
  violin: (
    <>
      <path d="M11.1 8V3.2h1.8V8" />
      <circle cx="12" cy="3" r="1.1" />
      <path d="M9.8 8c-1.9.4-2.5 2-1.7 3.2.4.6.3 1.2-.3 1.8-1.1 1.2-1 3.2.5 4 1.8 1.1 5.6 1.1 7.4 0 1.5-.8 1.6-2.8.5-4-.6-.6-.7-1.2-.3-1.8.8-1.2.2-2.8-1.7-3.2H9.8Z" />
      <path d="M3.2 15.5 20.8 9.2" />
    </>
  ),
  cello: (
    <>
      <path d="M10.8 8.2V2.4h2.4v5.8" />
      <path d="M9.4 8.2c-2.2.5-2.8 2.4-1.8 3.9.4.7.4 1.4-.3 2.1-1.2 1.3-1.2 3.6.4 4.5 2 1.2 6.6 1.2 8.6 0 1.6-.9 1.6-3.2.4-4.5-.7-.7-.7-1.4-.3-2.1 1-1.5.4-3.4-1.8-3.9H9.4Z" />
      <path d="M12 20.4v2M9.5 13.2l.5 1.8M14.5 13.2l-.5 1.8" />
    </>
  ),
  strings: (
    <>
      <path d="M6.5 3.5v17M11.5 3.5v17M16.5 3.5v17" />
      <path d="M3.5 16.5 20.5 9.5" />
      <path d="M4.5 20.5h15" />
    </>
  ),
  brass: (
    <>
      <path d="M2.4 12h11.8" />
      <path d="M14 10.6c2.2-.2 4.3-1.1 6.4-2.4v7.6c-2.1-1.3-4.2-2.2-6.4-2.4" />
      <path d="M7.2 12V8.2M10 12V8.2M12.8 12V8.2" />
      <path d="M6.2 8.2h2M9 8.2h2M11.8 8.2h2" />
      <path d="M7.2 12v2.8M10 12v2.8M12.8 12v2.8M7.2 14.8h5.6" />
    </>
  ),
  woodwind: (
    <>
      <path d="M10 2.8h4l.7 13.3 2.5 4.3c-3 1.3-7.4 1.3-10.4 0l2.5-4.3L10 2.8Z" />
      <path d="M12 6.5h.01M12 9.8h.01M12 13.1h.01" strokeWidth="2.5" />
    </>
  ),
  flute: (
    <>
      <path d="M2.5 13.5h19" />
      <path d="M8 13.5v-1.4M11.3 13.5v-1.4M14.6 13.5v-1.4M17.9 13.5v-1.4" />
      <circle cx="8" cy="10.8" r="1.2" />
      <circle cx="11.3" cy="10.8" r="1.2" />
      <circle cx="14.6" cy="10.8" r="1.2" />
      <circle cx="17.9" cy="10.8" r="1.2" />
      <rect x="3.8" y="12.3" width="2.4" height="2.4" rx="0.6" />
    </>
  ),
  saxophone: (
    <>
      <path d="M4.2 3.2h3.6a4.2 4.2 0 0 1 4.2 4.2v8a3.4 3.4 0 0 1-6.8 0v-1.6" />
      <path d="M5.2 13.8c-.6-1.8-1.4-2.8-2.4-4h7.2c-1 1.2-1.8 2.2-2.4 4" />
      <path d="M12 8.5h.01M12 11.5h.01M12 14.5h.01" strokeWidth="2.5" />
    </>
  ),
  organ: (
    <>
      <rect x="3.2" y="3.2" width="17.6" height="17.6" rx="2.2" />
      <path d="M6.8 5.2v4.6M10.2 5.2v4.6M13.6 5.2v4.6M17 5.2v4.6" />
      <path d="M5.5 6.6h2.6M8.9 7.4h2.6M12.3 6.2h2.6M15.7 7h2.6" />
      <path d="M3.2 11.8h17.6" />
      <path d="M6.8 11.8v9M12 11.8v9M17.2 11.8v9" />
      <path d="M9.4 11.8v3.8M14.6 11.8v3.8" strokeWidth="2.4" />
    </>
  ),
  bell: (
    <>
      <path d="M6.2 16.6h11.6l-1.5-2.7V9.6a4.3 4.3 0 0 0-8.6 0v4.3l-1.5 2.7Z" />
      <path d="M10.4 19.4a1.8 1.8 0 0 0 3.2 0" />
      <path d="M12 3.2v1.9" />
    </>
  ),

  loops: (
    <>
      <path d="M4.6 12a7.4 7.4 0 0 1 12.8-5.1L20 9.5" />
      <path d="M20 5v4.5h-4.5" />
      <path d="M19.4 12a7.4 7.4 0 0 1-12.8 5.1L4 14.5" />
      <path d="M4 19v-4.5h4.5" />
    </>
  ),
  loop: (
    <>
      <path d="M4.6 12a7.4 7.4 0 0 1 12.8-5.1L20 9.5" />
      <path d="M20 5v4.5h-4.5" />
      <path d="M19.4 12a7.4 7.4 0 0 1-12.8 5.1L4 14.5" />
      <path d="M4 19v-4.5h4.5" />
    </>
  ),
  drumloop: (
    <>
      <path d="M5.2 9.5a7.2 7.2 0 0 1 12.4-2.2l1.8 2.5" />
      <path d="M19.6 5.5v4.3h-4.3" />
      <circle cx="12" cy="13.4" r="4.3" />
    </>
  ),
  toploop: (
    <>
      <path d="M5.2 14.5a7.2 7.2 0 0 1 12.8-5l1.4 1.8" />
      <path d="M19.6 7v4.3h-4.3" />
      <path d="M8.5 16.5h7M10.5 19h3" />
    </>
  ),
  instrumentloop: (
    <>
      <path d="M4.6 12a7.4 7.4 0 0 1 12.8-5.1L20 9.5" />
      <path d="M20 5v4.5h-4.5" />
      <path d="M19.4 12a7.4 7.4 0 0 1-12.8 5.1L4 14.5" />
      <path d="M4 19v-4.5h4.5" />
      <path d="M10.3 13.6V8.8l3.8-.8v4.8" />
      <circle cx="9.2" cy="13.8" r="1.3" />
      <circle cx="13" cy="13" r="1.3" />
    </>
  ),

  vocals: (
    <>
      <rect x="9.3" y="3.2" width="5.4" height="9.6" rx="2.7" />
      <path d="M6.6 10.8a5.4 5.4 0 0 0 10.8 0M12 16.2v4.4M8.8 20.6h6.4" />
      <path d="M3.2 8.5c-.9 2-.9 4.5 0 6.5M20.8 8.5c.9 2 .9 4.5 0 6.5" />
    </>
  ),
  vocal: (
    <>
      <rect x="9" y="2.8" width="6" height="10.8" rx="3" />
      <path d="M6 10.8a6 6 0 0 0 12 0M12 16.8v4.2M8.2 21h7.6" />
      <path d="M9 6h6M9 9h6" opacity="0.6" />
    </>
  ),
  vocalchop: (
    <>
      <path d="M3.2 10v4M6.2 6v12" />
      <path d="M10.8 8v8M13.8 4.5v14" />
      <path d="M18.4 9.5v5M21.2 11v2" />
    </>
  ),
  vocalloop: (
    <>
      <path d="M18.8 9.4a7.2 7.2 0 1 0 .2 5.2" />
      <path d="M19.2 4.8v4.8h-4.8" />
      <rect x="10" y="7.6" width="4" height="6.6" rx="2" />
      <path d="M12 14.2v2.6" />
    </>
  ),

  fxgroup: (
    <>
      <path d="M10.4 3.4 12.3 8.6l5.2 1.9-5.2 1.9-1.9 5.2-1.9-5.2-5.2-1.9 5.2-1.9 1.9-5.2Z" />
      <path d="M18.8 3v3.6M17 4.8h3.6M19 16.2v3.4M17.3 17.9h3.4" />
    </>
  ),
  fx: (
    <>
      <path d="M10.4 3.4 12.3 8.6l5.2 1.9-5.2 1.9-1.9 5.2-1.9-5.2-5.2-1.9 5.2-1.9 1.9-5.2Z" />
      <path d="M18.8 3v3.6M17 4.8h3.6M19 16.2v3.4M17.3 17.9h3.4" />
    </>
  ),
  riser: (
    <>
      <path d="M3.8 19c6.2 0 10.4-5.2 15.4-13.8" />
      <path d="M12.6 5.2h6.6v6.6" />
    </>
  ),
  downlifter: (
    <>
      <path d="M3.8 5c6.2 0 10.4 5.2 15.4 13.8" />
      <path d="M12.6 18.8h6.6v-6.6" />
    </>
  ),
  sweep: (
    <>
      <path d="M3 15.5c4 0 5-8 10-8 3.6 0 5.2 4.5 8 3.2" />
      <path d="M3 19.5c5 0 7-4 11-4 2.5 0 4.5 1.5 7 1.2" opacity="0.55" />
    </>
  ),
  impact: (
    <>
      <path d="M12 2.6 14.6 7.4l5.4-1.2-2.6 5 3.8 4-5.4.4-1.4 5.2-3-4.6-5 1.6 2.2-5-3.8-3.8 5.2-.8L12 2.6Z" />
      <circle cx="12" cy="12.2" r="1.8" />
    </>
  ),
  transition: (
    <>
      <path d="M3 8h11.5M11.5 5l3 3-3 3" />
      <path d="M21 16H9.5M12.5 13l-3 3 3 3" />
    </>
  ),
  oneshot: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <circle cx="12" cy="12" r="2.4" />
      <path d="M12 1.8v2.6M12 19.6v2.6M1.8 12h2.6M19.6 12h2.6" />
    </>
  ),
  ir: (
    <>
      <path d="M4.5 19.5h16" />
      <path d="M6 19.5V3.5" />
      <path d="M8.5 19.5c1.2-6.5 2.4-8.5 3.8-4.8s2.6 3.6 3.9.9 2.2 3.2 4.3 3.2" />
    </>
  ),

  midi: (
    <>
      <circle cx="12" cy="12" r="9.2" />
      <circle cx="8" cy="9" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="12" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="16" cy="9" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="9.2" cy="14.5" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="14.8" cy="14.5" r="1.15" fill="currentColor" stroke="none" />
    </>
  ),
  midiloop: (
    <>
      <path d="M4.6 12a7.4 7.4 0 0 1 12.8-5.1L20 9.5" />
      <path d="M20 5v4.5h-4.5" />
      <path d="M19.4 12a7.4 7.4 0 0 1-12.8 5.1L4 14.5" />
      <path d="M4 19v-4.5h4.5" />
      <circle cx="12" cy="12" r="2.2" />
    </>
  ),
  midichord: (
    <>
      <rect x="4.5" y="3.8" width="14.5" height="3.8" rx="1.2" />
      <rect x="4.5" y="10.1" width="10.5" height="3.8" rx="1.2" />
      <rect x="4.5" y="16.4" width="14.5" height="3.8" rx="1.2" />
    </>
  ),
  midiscale: (
    <>
      <rect x="3" y="16.8" width="5.2" height="3.8" rx="1" />
      <rect x="9.4" y="11.2" width="5.2" height="3.8" rx="1" />
      <rect x="15.8" y="5.6" width="5.2" height="3.8" rx="1" />
    </>
  ),
  mididrum: (
    <>
      <rect x="4" y="4.2" width="4" height="4" rx="0.9" />
      <rect x="10" y="4.2" width="4" height="4" rx="0.9" fill="currentColor" />
      <rect x="16" y="4.2" width="4" height="4" rx="0.9" />
      <rect x="4" y="10" width="4" height="4" rx="0.9" />
      <rect x="10" y="10" width="4" height="4" rx="0.9" />
      <rect x="16" y="10" width="4" height="4" rx="0.9" fill="currentColor" />
      <rect x="4" y="15.8" width="4" height="4" rx="0.9" fill="currentColor" />
      <rect x="10" y="15.8" width="4" height="4" rx="0.9" />
      <rect x="16" y="15.8" width="4" height="4" rx="0.9" />
    </>
  ),

  uncategorized: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M9.8 9.4a2.4 2.4 0 0 1 4.6.7c0 1.6-2.4 1.9-2.4 3.2" />
      <path d="M12 16.9h.01" strokeWidth="2.4" />
    </>
  ),
  all: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </>
  ),
  favorites: <path d="m12 3.4 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.4Z" />,
  recent: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.3V12l3.1 2" />
    </>
  ),
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M7 7l.8 13h8.4L17 7M10.5 10.5v6M13.5 10.5v6" />,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M4.8 20.2c.8-3.6 3.6-5.6 7.2-5.6s6.4 2 7.2 5.6" /></>,
  smart: <path d="M12 3.5a5 5 0 0 0-5 5c0 1.8.9 3 1.8 4.1.6.8.9 1.6.9 2.4h4.6c0-.8.3-1.6.9-2.4.9-1.1 1.8-2.3 1.8-4.1a5 5 0 0 0-5-5ZM10 18.5h4M10.8 20.8h2.4" />,
};

const NAME_ALIASES: Record<string, CategoryIconKey> = {
  drums: 'drums',
  kick: 'kick',
  snare: 'snare',
  clap: 'clap',
  'hi-hat': 'hihat',
  hihat: 'hihat',
  'closed hat': 'hihat',
  'open hat': 'openhat',
  openhat: 'openhat',
  percussion: 'percussion',
  perc: 'percussion',
  rim: 'rim',
  rimshot: 'rim',
  shaker: 'shaker',
  tom: 'tom',
  cymbal: 'cymbal',
  crash: 'crash',
  ride: 'ride',

  bass: 'bass',
  '808 bass': '808',
  '808': '808',
  'sub bass': 'sub',
  sub: 'sub',
  'bass guitar': 'bassguitar',
  'acoustic bass': 'acousticbass',

  synths: 'synth',
  synth: 'synth',
  'synth lead': 'lead',
  lead: 'lead',
  pad: 'pad',
  pluck: 'pluck',
  arp: 'arp',
  chord: 'chord',
  stab: 'stab',
  wavetable: 'wavetable',

  instruments: 'instruments',
  piano: 'piano',
  keys: 'piano',
  guitar: 'guitar',
  'electric guitar': 'electricguitar',
  violin: 'violin',
  cello: 'cello',
  strings: 'strings',
  brass: 'brass',
  woodwind: 'woodwind',
  flute: 'flute',
  saxophone: 'saxophone',
  organ: 'organ',
  bell: 'bell',

  loops: 'loops',
  'drum loop': 'drumloop',
  'top loop': 'toploop',
  loop: 'loop',
  'instrument loop': 'instrumentloop',

  vocals: 'vocals',
  'vocal & fx': 'vocals',
  vocal: 'vocal',
  'vocal chop': 'vocalchop',
  'vocal loop': 'vocalloop',
  choir: 'vocals',

  fx: 'fx',
  effects: 'fxgroup',
  riser: 'riser',
  downlifter: 'downlifter',
  sweep: 'sweep',
  impact: 'impact',
  transition: 'transition',
  'one shot': 'oneshot',
  oneshot: 'oneshot',
  'impulse response': 'ir',

  midi: 'midi',
  'midi loop': 'midiloop',
  'midi chord': 'midichord',
  'midi scale': 'midiscale',
  'midi drum': 'mididrum',

  uncategorized: 'uncategorized',
  all: 'all',
  favorites: 'favorites',
  recent: 'recent',
  trash: 'trash',
  user: 'user',
  smart: 'smart',
};

export const nameToKey: Record<string, string> = Object.fromEntries(
  Object.entries(NAME_ALIASES).map(([name, key]) => [name, key]),
);
export const iconMap: Record<string, React.ReactNode> = Object.fromEntries(
  Object.entries(NAME_ALIASES).map(([name, key]) => [name, SHAPES[key]]),
);

interface CategoryIconProps {
  name: string;
  size?: number;
  stroke?: number;
  color?: string;
}

const FALLBACK_FOLDER = (
  <path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.9l2 2h7A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9.9Z" />
);

const CategoryIcon: React.FC<CategoryIconProps> = ({ name, size = 16, stroke = 1.6, color }) => {
  const lower = (name || '').trim().toLowerCase();
  const key = NAME_ALIASES[lower];
  const shape = key ? SHAPES[key] : FALLBACK_FOLDER;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      color={color}
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}
      aria-hidden="true"
    >
      {shape}
    </svg>
  );
};

export default CategoryIcon;
