import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const workflows = fs.readdirSync(new URL('../.github/workflows/', import.meta.url)).map((f) => [f, read(`.github/workflows/${f}`)]);

test('IPO-01: 워크플로에 NEXT_PUBLIC_ 이름의 계정 정보가 없다', () => {
    for (const [name, body] of workflows) assert.doesNotMatch(body, /NEXT_PUBLIC_FINUTS|secrets\.FINUTS/, name);
});

test('IPO-02 부분 완화: 잠금 파일이 package.json 과 일치하고 워크플로는 npm ci 만 쓴다', () => {
    const pkg = JSON.parse(read('package.json'));
    const root = JSON.parse(read('package-lock.json')).packages[''];
    assert.deepEqual(root.dependencies, pkg.dependencies);
    assert.deepEqual(root.devDependencies, pkg.devDependencies);
    for (const [name, body] of workflows) assert.doesNotMatch(body, /npm install/, name);
});

test('IPO-02 부분 완화: 액션은 커밋 해시로 고정돼 있고 권한이 명시돼 있다', () => {
    for (const [name, body] of workflows) {
        for (const [, ref] of body.matchAll(/uses:\s*[^@\s]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, `${name} ${ref}`);
        assert.match(body, /permissions:/, name);
    }
});

test('IPO-03: self-hosted 를 쓰는 워크플로가 없다(러너 서비스 제거는 별도 확인)', () => {
    for (const [name, body] of workflows) assert.doesNotMatch(body, /runs-on:\s*self-hosted/, name);
});
