import mark from './sofrim-mark.svg?inline';

export function Brand() {
  return <div className="brand">
    <img className="brand-icon" src={mark} width={42} height={42} alt=""/>
    <bdi className="brand-wordmark" dir="ltr" lang="en">
      <span className="sr-only">SOFRIM</span>
      <svg viewBox="0 0 141 29" fill="currentColor" aria-hidden="true">
        <path d="M19.7 5H8.2C3.8 5 1 7.6 1 11.3c0 3.1 1.9 5.2 5.5 6.1l6.8 1.8c1.1.3 1.6.7 1.6 1.4 0 .8-.6 1.3-1.8 1.3H1V27h12.2c4.6 0 7.6-2.7 7.6-6.5 0-3.1-1.9-5.2-5.4-6.1l-6.9-1.8c-1-.3-1.6-.7-1.6-1.3 0-.8.6-1.2 1.7-1.2h8.3Z"/>
        <path d="M36 4.6c7.1 0 11.7 4.6 11.7 11.4S43.1 27.4 36 27.4 24.3 22.8 24.3 16 28.9 4.6 36 4.6Zm0 5.4c-3.5 0-5.7 2.3-5.7 6s2.2 6 5.7 6 5.7-2.3 5.7-6-2.2-6-5.7-6Z" fillRule="evenodd"/>
        <path d="M52.5 5h18.8l-2.8 5.2H58.4v4.1h9.4v5h-9.4V27h-5.9Z"/>
        <path d="M75.4 5h11.1c5.2 0 8.3 3 8.3 7.3 0 3.2-1.5 5.4-4.3 6.5l5.4 8.2H89l-4.8-7.4h-2.9V27h-5.9Zm5.9 5.1v4.7H86c1.9 0 2.9-.9 2.9-2.4s-1-2.3-2.9-2.3Z" fillRule="evenodd"/>
        <path d="M100 5h5.9v22H100Z"/>
        <path d="M111.8 5h5.8l8.6 10.3L134.9 5h5.7v22h-5.7V13.6l-8.7 9.8-8.7-9.8V27h-5.7Z"/>
      </svg>
    </bdi>
  </div>;
}
