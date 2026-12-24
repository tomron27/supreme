import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

type Point = { x: number; y: number; id: number; held: boolean; moved: boolean };
export type HoldDrag = { start: (x:number,y:number) => boolean; move: (x:number,y:number) => void; end: (x:number,y:number,cancel:boolean) => void };
const control = (target: EventTarget | null) => target instanceof Element && target.closest('[data-row-control]');

export function useLongPress(drag?: HoldDrag) {
  const row = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const point = useRef<Point | null>(null);
  const suppressClick = useRef(0);
  const current = useRef(drag);
  current.current = drag;

  function finish(x:number,y:number,cancel:boolean) {
    clearTimeout(timer.current);
    const previous=point.current;
    point.current=null;
    if (previous?.held) {
      suppressClick.current=performance.now()+500;
      current.current?.end(x,y,cancel || !previous.moved);
    }
  }
  function begin(x:number,y:number,id:number,capture?:()=>void) {
    if (!current.current || point.current) return;
    suppressClick.current=0;
    const next={x,y,id,held:false,moved:false};
    point.current=next;
    timer.current=setTimeout(()=>{
      if (point.current!==next || !current.current?.start(x,y)) { point.current=null;return; }
      next.held=true; capture?.();
    },550);
  }
  function move(x:number,y:number) {
    const previous=point.current;
    if (!previous) return;
    const distance=Math.hypot(x-previous.x,y-previous.y);
    if (!previous.held) { if(distance>10) finish(x,y,true);return; }
    if(distance>=5) previous.moved=true;
    if(previous.moved) current.current?.move(x,y);
  }

  useEffect(()=>{
    const node=row.current;
    if(!node || !drag) return;
    const touchStart=(e:TouchEvent)=>{
      const touch=e.changedTouches[0];
      if(e.touches.length!==1) {finish(0,0,true);return;}
      if(touch&&!control(e.target)) begin(touch.clientX,touch.clientY,touch.identifier);
    };
    const touchMove=(e:TouchEvent)=>{
      const touch=Array.from(e.changedTouches).find(t=>t.identifier===point.current?.id);
      if(!touch) return;
      if(point.current?.held){
        if(!e.cancelable){finish(touch.clientX,touch.clientY,true);return;}
        e.preventDefault();
      }
      move(touch.clientX,touch.clientY);
    };
    const touchEnd=(cancel:boolean)=>(e:TouchEvent)=>{
      const touch=Array.from(e.changedTouches).find(t=>t.identifier===point.current?.id);
      if(!touch) return;
      if(point.current?.held && e.cancelable) e.preventDefault();
      finish(touch.clientX,touch.clientY,cancel);
    };
    const ended=touchEnd(false),canceled=touchEnd(true);
    node.addEventListener('touchstart',touchStart,{passive:true});
    node.addEventListener('touchmove',touchMove,{passive:false});
    node.addEventListener('touchend',ended,{passive:false});
    node.addEventListener('touchcancel',canceled);
    return ()=>{
      node.removeEventListener('touchstart',touchStart);node.removeEventListener('touchmove',touchMove);
      node.removeEventListener('touchend',ended);node.removeEventListener('touchcancel',canceled);
      finish(0,0,true);
    };
    // Install for the lifetime of the reorderable row, not for each render during the gesture.
  },[Boolean(drag)]);

  return { ref:row,
    onPointerDown(e:PointerEvent<HTMLDivElement>) {
      if(e.pointerType==='touch'||!e.isPrimary||e.button!==0||control(e.target)) return;
      const node=e.currentTarget,id=e.pointerId;
      begin(e.clientX,e.clientY,id,()=>{if(node.isConnected) {try {node.setPointerCapture(id);} catch {finish(0,0,true);}}});
    },
    onPointerMove(e:PointerEvent<HTMLDivElement>) {if(e.pointerType!=='touch'&&point.current?.id===e.pointerId) move(e.clientX,e.clientY);},
    onPointerUp(e:PointerEvent<HTMLDivElement>) {if(e.pointerType!=='touch'&&point.current?.id===e.pointerId) finish(e.clientX,e.clientY,false);},
    onPointerCancel(e:PointerEvent<HTMLDivElement>) {if(e.pointerType!=='touch'&&point.current?.id===e.pointerId) finish(e.clientX,e.clientY,true);},
    onPointerLeave(e:PointerEvent<HTMLDivElement>) {if(e.pointerType!=='touch'&&point.current?.id===e.pointerId&&!point.current.held) finish(e.clientX,e.clientY,true);},
    onLostPointerCapture(e:PointerEvent<HTMLDivElement>) {if(e.pointerType!=='touch'&&point.current?.id===e.pointerId) finish(e.clientX,e.clientY,true);},
    onContextMenu(e:MouseEvent<HTMLDivElement>) { if(point.current&&!control(e.target)) e.preventDefault(); },
    onClickCapture(e:MouseEvent<HTMLDivElement>) {
      if(performance.now()<suppressClick.current && !control(e.target) && e.detail>0){ e.preventDefault();e.stopPropagation();suppressClick.current=0; }
    },
  };
}
