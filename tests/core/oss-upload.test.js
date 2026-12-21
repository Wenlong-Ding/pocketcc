// OSS V1 签名单测：只验 StringToSign 规范（x-oss-* 小写排序、其余头忽略）与 HMAC-SHA1 形态，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ossStringToSign, signOssV1 } from '../../scripts/oss-upload.mjs';

test('StringToSign：x-oss-* 头小写化、按字典序、仅收 x-oss-*', () => {
  const sts = ossStringToSign({
    method: 'PUT',
    contentMd5: 'eB5eJF1ptWaXm4bijSPyxw==',
    contentType: 'text/html',
    date: 'Wed, 28 Dec 2022 10:27:41 GMT',
    ossHeaders: {
      'X-OSS-Meta-Magic': ' rabbit ',
      'X-OSS-Forbid-Overwrite': 'true',
      'cache-control': 'no-cache',
      'x-oss-meta-author': 'foo@example.com',
    },
    bucket: 'oss-example',
    key: 'nelson',
  });
  assert.equal(
    sts,
    'PUT\n' +
      'eB5eJF1ptWaXm4bijSPyxw==\n' +
      'text/html\n' +
      'Wed, 28 Dec 2022 10:27:41 GMT\n' +
      'x-oss-forbid-overwrite:true\n' +
      'x-oss-meta-author:foo@example.com\n' +
      'x-oss-meta-magic:rabbit\n' +
      '/oss-example/nelson',
  );
});

test('StringToSign：无 x-oss-* 头时为空串（GET 路径）', () => {
  const sts = ossStringToSign({
    method: 'GET',
    contentMd5: '',
    contentType: '',
    date: 'Wed, 28 Dec 2022 10:27:41 GMT',
    ossHeaders: {},
    bucket: 'pocketcc',
    key: 'extension/release/latest.json',
  });
  assert.equal(
    sts,
    'GET\n\n\nWed, 28 Dec 2022 10:27:41 GMT\n/pocketcc/extension/release/latest.json',
  );
});

test('Authorization：OSS <id>:<base64(HMAC-SHA1(secret, StringToSign))>', () => {
  const input = {
    method: 'GET',
    contentMd5: '',
    contentType: '',
    date: 'Wed, 28 Dec 2022 10:27:41 GMT',
    ossHeaders: {},
    bucket: 'pocketcc',
    key: 'dashcam/snapshot/win-x64/latest.json',
    accessKeyId: 'TESTAKID0001',
    accessKeySecret: 'test-secret',
  };
  const expected =
    'OSS TESTAKID0001:' +
    createHmac('sha1', 'test-secret').update(ossStringToSign(input), 'utf8').digest('base64');
  assert.equal(signOssV1(input), expected);
  assert.ok(signOssV1(input).startsWith('OSS TESTAKID0001:'));
});
