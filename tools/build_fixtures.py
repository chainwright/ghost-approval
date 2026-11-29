#!/usr/bin/env python3
"""Build fixtures/ from real Jira records saved by spikes 4, 5, CDE test 2 and D1 (2026-11-28/29, site one-atlas-tgca).
Run: python3 tools/build_fixtures.py   (reads ../../sample_room/** and ../d1/**; writes fixtures/*.json + fixtures/INDEX.json)
Redaction: emails, avatars and _links are dropped; accountIds are replaced by stable pseudonyms (same id -> same pseudonym
across all files), keeping the 6-digit prefix (557058 = Automation for Jira). Display names and accountType are kept.
expectedClass is the ground truth of HOW the approval was made in the spike (the path we ran), not a classifier output."""
import json, os, re, glob
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..'))
SR = os.path.abspath(os.path.join(ROOT, '..', '..', 'sample_room')); D1 = os.path.abspath(os.path.join(ROOT, '..', 'd1'))
OUT = os.path.join(ROOT, 'fixtures')
ids = {}
def pseud(a):
    if a not in ids:
        pre = a.split(':')[0] if ':' in a else 'legacy'
        ids[a] = f'{pre}:anon-{len(ids)+1:02d}'
    return ids[a]
ID_ANY = re.compile(r'\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{24}\b')
def scrub(x):
    if isinstance(x, dict):
        out = {}
        for k, v in x.items():
            if k in ('emailAddress', 'avatarUrls', '_links', 'self', 'contextToken'): continue
            if k == 'accountId' and isinstance(v, str): out[k] = pseud(v); continue
            out[k] = scrub(v)
        return out
    if isinstance(x, list): return [scrub(v) for v in x]
    if isinstance(x, str): return ID_ANY.sub(lambda m: pseud(m.group(0)), x)
    return x
def load(p):
    d = json.load(open(p))
    if isinstance(d, dict) and set(d) == {'status', 'body'}: return d['status'], d['body']
    return 200, d
CLASS = {}
rows = json.load(open(os.path.join(SR, 'spike5', 'rows.json')))
PATH2CLASS = {'P1 API': ('hand', 'person approves via servicedeskapi REST'), 'P2 click': ('hand', 'person clicks Approve (issue view or portal)'),
              'P3 rule default': ('app', 'Automation rule, default actor Automation for Jira'), 'P4 rule as person': ('ghost', 'Automation rule, actor = the approver himself'),
              'P5 two groups, hand': ('hand', 'two-group step closed by one hand vote')}
src = []
for r in rows:
    c, how = PATH2CLASS[r['path']]; k = r['key']
    src.append(dict(key=k, cls=c, how=how, origin='spike5', appr=f'{SR}/spike5/{k}_approvals.json', cl=f'{SR}/spike5/{k}_changelog.json',
                    ev=f'{SR}/spike5/{k}_event_approval.json'))
for k, c, how in [('ITO-9642', 'app', 'existing ITO rule, default actor Automation for Jira'), ('ITO-9645', 'hand', 'person approves via REST'), ('ITO-9652', 'ghost', 'throwaway rule, actor = the approver himself')]:
    src.append(dict(key=k, cls=c, how=how, origin='spike4', appr=f'{SR}/spike4/{k}_approvals_final.json', cl=f'{SR}/spike4/{k}_changelog_final.json'))
for k, c in [('ENGS-59', 'ghost'), ('ENGS-60', 'ghost'), ('ENGS-61', 'hand'), ('ENGS-62', 'hand'), ('ENGS-63', 'hand')]:
    src.append(dict(key=k, cls=c, how='rule, actor = the approver himself' if c == 'ghost' else ('person approves via REST' + (', then Summary edited (drift control)' if k == 'ENGS-63' else '')),
                    origin='cde2', appr=f'{SR}/cde2/{k}_approvals_final.json', cl=f'{SR}/cde2/{k}_changelog_final.json'))
src.append(dict(key='SECOPS-165', cls='no-record', how='[System] Change issue type with no request type; approval endpoint 404 vpOriginMissing (spike 5 text; body not saved)', origin='spike5',
                appr=None, cl=f'{SR}/spike5/SECOPS-165_changelog.json'))
for k, c, how in [('ENGS-64', 'hand', 'person approves via REST'), ('ENGS-65', 'hand', 'person approves via REST'), ('ENGS-66', 'ghost', 'rule, actor = the approver himself'),
                  ('ENGS-67', 'ghost', 'rule, actor = the approver himself'), ('ENGS-68', 'no-record', 'issue created via /rest/api/3/issue, no request type'), ('ENGS-69', 'no-record', 'issue created via /rest/api/3/issue, no request type')]:
    src.append(dict(key=k, cls=c, how=how, origin='d1', appr=f'{D1}/{k}_approvals_final.json', cl=f'{D1}/{k}_changelog_final.json', ev=f'{D1}/q3_{k}_event_approval.json'))
for k in ('ITO-9641', 'ITS-6263'):
    src.append(dict(key=k, cls='no-record', how='existing site change with a request type but no approval step: approval endpoint 200, size 0 (read-only in D1)', origin='d1-readonly',
                    appr=f'{D1}/{k}_approvals_readonly.json', cl=f'{D1}/{k}_changelog_readonly.json'))
# asApp views measured in D1 (ids already cut to 12 chars there, so they are mapped by prefix to the pseudonyms)
asapp = {}
for f in ['q1_webtrigger_asApp_probe.json', 'q1_webtrigger_asApp_probe_ghost.json']:
    d = json.load(open(f'{D1}/{f}'))
    for k in ('ENGS-64', 'ENGS-65', 'ENGS-66', 'ENGS-67', 'ENGS-68', 'ENGS-69'):
        a = d['approvals'][k]['asApp']
        if k in ('ENGS-66', 'ENGS-67') and 'ghost' not in f: continue
        asapp[k] = a
index = []
os.makedirs(OUT, exist_ok=True)
for s in src:
    fx = {'key': s['key'], 'expectedClass': s['cls'], 'how': s['how'], 'origin': s['origin'], 'site': 'one-atlas-tgca (dev)',
          'approvalsView': 'admin-rest (token user = site admin; full approver list)'}
    if s['appr'] and os.path.exists(s['appr']):
        st, body = load(s['appr']); fx['approvals'] = {'status': st, 'body': scrub(body)}
    elif s['cls'] == 'no-record':
        fx['approvals'] = {'status': 404, 'body': {'errorMessage': "Either you don't have access to this request type, or it doesn't exist.", 'i18nErrorMessage': {'i18nKey': 'sd.customerview.error.vpOriginMissing', 'parameters': []}}, 'note': 'body as measured on ENGS-68/69 in D1; SECOPS-165 status from spike 5 text'}
    _, cl = load(s['cl']); fx['changelog'] = scrub(cl)
    if s.get('ev') and os.path.exists(s['ev']):
        ev = json.load(open(s['ev'])); fx['event'] = scrub({k: ev.get(k) for k in ('atlassianId', 'associatedUsers', 'selfGenerated', 'changelog', 'customFieldsStatus') if k in ev} | {'approvalsField': (ev.get('customFields') or {}).get('customfield_10026')})
    if s['key'] in asapp:
        a = asapp[s['key']]
        def m(p):
            for full, ps in ids.items():
                if full.startswith(p): return ps
            return p + '…'
        fx['asAppView'] = {'status': a['status'], 'size': a.get('size'), 'values': [{**v, 'approvers': [[m(i), dcs] for i, dcs in v['approvers']]} for v in (a.get('values') or [])], 'body': a.get('body')}
    if s['cls'] == 'no-record': fx['noRecordKind'] = '404-vpOriginMissing' if fx['approvals']['status'] == 404 else '200-empty'
    name = f"{s['cls']}__{s['key']}.json"
    json.dump(fx, open(os.path.join(OUT, name), 'w'), indent=1)
    index.append({'file': name, 'key': s['key'], 'expectedClass': s['cls'], 'noRecordKind': fx.get('noRecordKind'), 'origin': s['origin'], 'hasEvent': 'event' in fx, 'hasAsAppView': 'asAppView' in fx})
from collections import Counter
cnt = Counter(i['expectedClass'] for i in index)
json.dump({'counts': dict(cnt), 'total': len(index), 'fixtures': index}, open(os.path.join(OUT, 'INDEX.json'), 'w'), indent=1)
blob = open(os.path.join(OUT, 'INDEX.json')).read() + ''.join(open(os.path.join(OUT, i['file'])).read() for i in index)
assert '@' not in blob.replace('"@', ''), 'email-like string left'
for full in ids: assert full not in blob, 'raw accountId left'
print(dict(cnt), 'total', len(index))
