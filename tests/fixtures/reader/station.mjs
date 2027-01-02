import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const hidden = ['非公开文件头甲','作者计划乙','旧意见丙','他说，拉我一把。'];

export async function station(root, invoke) {
  await writeFile(join(root,'outline','book.md'),hidden[1]);
  const chapters = [];
  for (const id of ['ch-001','ch-002']) {
    const body = (await readFile(new URL('./'+id+'.md',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
    const source = '---\nprivate: '+hidden[0]+'\n---\n'+body;
    await writeFile(join(root,'chapters',id+'.md'),source);
    const delta = join(root,id+'.json');
    const quote = id==='ch-001' ? '您坐那么近。' : '我爬得可快了。';
    await writeFile(delta,JSON.stringify({chapterId:id, summary:'车站里的夜谈',sceneDeltas:[{
      sceneId:id+'-s',storyTime:{era:'now',day:1,slot:chapters.length+1,orderKey:id},
      mutations:[{type:'world.fact',key:id,value:true,evidenceQuote:quote}],
    }]}));
    const staged = await invoke('stage','submit','--chapter',id,'--file',delta);
    await invoke('review','record','--chapter',id,'--dimension','reader','--severity','info','--message',hidden[2],'--quote',quote);
    chapters.push({chapterId:id,body,source,submissionId:staged.submission.id});
  }
  return chapters;
}
