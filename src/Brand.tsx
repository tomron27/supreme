import inlineMark from './supreme-mark.svg?inline';
import hostedMark from './supreme-mark.svg?no-inline';

// The standalone demo embeds the icon; staging uses a same-origin asset under CSP.
const mark = import.meta.env.MODE === 'staging' ? hostedMark : inlineMark;

export function Brand() {
  return <div className="brand">
    <img className="brand-icon" src={mark} width={42} height={42} alt=""/>
    <bdi className="brand-wordmark" dir="ltr" lang="en">
      <span className="sr-only">SUPREME</span>
      <svg viewBox="0 0 182 29" fill="currentColor" aria-hidden="true">
        <path d="M19.7 5H8.2C3.8 5 1 7.6 1 11.3c0 3.1 1.9 5.2 5.5 6.1l6.8 1.8c1.1.3 1.6.7 1.6 1.4 0 .8-.6 1.3-1.8 1.3H1V27h12.2c4.6 0 7.6-2.7 7.6-6.5 0-3.1-1.9-5.2-5.4-6.1l-6.9-1.8c-1-.3-1.6-.7-1.6-1.3 0-.8.6-1.2 1.7-1.2h8.3Z"/>
        <path d="M25 5h5.9v12.1c0 3.1 1.7 4.8 4.7 4.8s4.7-1.7 4.7-4.8V5h5.9v12.4c0 6.4-3.9 10-10.6 10s-10.6-3.6-10.6-10Z"/>
        <path d="M51 5h11.3c5.2 0 8.4 3 8.4 7.4 0 4.5-3.2 7.6-8.4 7.6h-5.4v7H51Zm5.9 5.1v4.8h4.9c2 0 3-1 3-2.5s-1-2.3-3-2.3Z" fillRule="evenodd"/>
        <path d="M75.4 5h11.1c5.2 0 8.3 3 8.3 7.3 0 3.2-1.5 5.4-4.3 6.5l5.4 8.2H89l-4.8-7.4h-2.9V27h-5.9Zm5.9 5.1v4.7H86c1.9 0 2.9-.9 2.9-2.4s-1-2.3-2.9-2.3Z" fillRule="evenodd"/>
        <path d="M100 5h20l-2.7 5.2h-11.4v3.3h11v4.9h-11v3.4H120V27h-20Z"/>
        <path transform="translate(14)" d="M111.8 5h5.8l8.6 10.3L134.9 5h5.7v22h-5.7V13.6l-8.7 9.8-8.7-9.8V27h-5.7Z"/>
        <path transform="translate(61)" d="M100 5h20l-2.7 5.2h-11.4v3.3h11v4.9h-11v3.4H120V27h-20Z"/>
      </svg>
    </bdi>
  </div>;
}
