// "Changelog" page: renders the CHANGELOG.md shipped with this server.
const esc=value=>String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const inline=text=>esc(text).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');

export function changelogMarkup(markdown,installed){
 const releases=[];let list=null;
 for(const line of markdown.split(/\r?\n/)){
  const release=/^## (.+)/.exec(line),section=/^### (.+)/.exec(line),item=/^- (.+)/.exec(line);
  if(release){releases.push({title:release[1],html:'',items:[]});list=null;continue;}
  const current=releases.at(-1);
  if(!current)continue;
  if(section){current.items.push({section:section[1],entries:[]});list=current.items.at(-1);}
  else if(item){if(!list){list={section:'',entries:[]};current.items.push(list);}list.entries.push(item[1]);}
  else if(line.trim()&&list?.entries.length&&/^\s/.test(line))list.entries[list.entries.length-1]+=' '+line.trim();
 }
 return releases.map(release=>`<section class="panel"><div class="panel-head"><div><span class="panel-title">${inline(release.title)}</span>${release.title.split(' ')[0]===installed?'<div class="panel-sub">Installed on this server</div>':''}</div></div><div class="panel-body">${
  release.items.map(group=>`${group.section?`<h3>${inline(group.section)}</h3>`:''}<ul>${group.entries.map(entry=>`<li>${inline(entry)}</li>`).join('')}</ul>`).join('')}</div></section>`).join('');
}
