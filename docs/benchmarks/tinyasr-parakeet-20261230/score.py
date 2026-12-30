import json,re,statistics,pathlib,sys
p=pathlib.Path(sys.argv[1]) if len(sys.argv)>1 else pathlib.Path(__file__).parent
ref=json.loads((p/'reference.json').read_text());data=json.loads((p/'results.json').read_text())
def norm(s):return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*",s.lower().replace('’',"'"))
def align(a,b):
 d=[[0]*(len(b)+1) for _ in range(len(a)+1)]
 for i in range(len(a)+1):d[i][0]=i
 for j in range(len(b)+1):d[0][j]=j
 for i in range(1,len(a)+1):
  for j in range(1,len(b)+1):d[i][j]=min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]!=b[j-1]))
 i,j=len(a),len(b);edits=[]
 while i or j:
  if i and j and d[i][j]==d[i-1][j-1]+(a[i-1]!=b[j-1]):
   if a[i-1]!=b[j-1]:edits.append(['S',a[i-1],b[j-1]])
   i-=1;j-=1
  elif i and d[i][j]==d[i-1][j]+1:edits.append(['D',a[i-1],'']);i-=1
  else:edits.append(['I','',b[j-1]]);j-=1
 return d[-1][-1],edits[::-1]
rtext=''.join(w['text'] for w in ref);a=norm(rtext);results=[]
for row in data['records']:
 if not row.get('output'):continue
 words=row['output']['words'];txt=' '.join(w.get('text',w.get('word','')) for w in words);b=norm(txt);n,edits=align(a,b);c,_=align(' '.join(a),' '.join(b))
 results.append({'engine':row['engine'],'run':row['run'],'seconds':row['output']['seconds'],'totalSeconds':row['totalSeconds'],'wer':n/len(a),'errors':n,'referenceWords':len(a),'cer':c/len(' '.join(a)),'edits':edits,'text':txt,'device':[e for e in row['events'] if e['type']=='device']})
(p/'scores.json').write_text(json.dumps(results,indent=2));print(json.dumps(results,indent=2))
