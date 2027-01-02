// 合成原型。编辑区隐藏 BOM、统一显示 LF，保存时仅拼接改动涉及的字节。
function project(bytes) {
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const enc=new TextEncoder();
  const bom=raw.startsWith('\uFEFF')?1:0;
  const source=raw.slice(bom);
  let view='',offset=bom*3;
  const positions=new Map([[0,offset]]);
  for(const {segment} of new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(source)){
    view+=segment.replace(/\r\n?/g,'\n');
    offset+=enc.encode(segment).length;
    positions.set(view.length,offset);
  }
  function range(a,b){
    if(a>b||!positions.has(a)||!positions.has(b)) throw Error('请完整选择字符');
    return [positions.get(a),positions.get(b)];
  }
  function patch(a,b,text){
    const [lo,hi]=range(a,b);
    const eol=source.match(/\r\n?|\n/)?.[0]??'\n';
    const insert=enc.encode(text.replace(/\r\n?|\n/g,eol));
    const out=new Uint8Array(lo+insert.length+bytes.length-hi);
    out.set(bytes.subarray(0,lo));
    out.set(insert,lo);
    out.set(bytes.subarray(hi),lo+insert.length);
    return out;
  }
  return {view,range,patch};
}
// 编辑事务内只移动显示锚点。遇到交叠或新字素合并，停止自动定位。
function follow(before,after,[a,b],l,r){
  const delta=after.view.length-before.view.length;
  const next=r<=a?[a+delta,b+delta]:l>=b?[a,b]:null;
  if(!next||before.view.slice(a,b)!==after.view.slice(...next))return null;
  try{return after.range(...next)}catch{return null}
}
globalThis.probe={project,follow};
