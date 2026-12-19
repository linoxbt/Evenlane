// The backup uploader signs its own S3 requests, so check it against AWS's published SigV4 examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
// @ts-expect-error plain .mjs script without type declarations
import { signV4, objectUrl } from "../../../scripts/s3-put.mjs";

const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };

test("SigV4 test suite: get-vanilla", () => {
  const { signature } = signV4({
    method: "GET", url: "https://example.amazonaws.com/", region: "us-east-1", service: "service",
    now: new Date("2015-08-30T12:36:00Z"), ...creds,
  });
  assert.equal(signature, "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
});

test("S3 docs: PUT object example, with an encoded key", () => {
  const body = "Welcome to Amazon S3.";
  const { signature, headers } = signV4({
    method: "PUT", url: "https://examplebucket.s3.amazonaws.com/test$file.text", region: "us-east-1",
    now: new Date("2013-05-24T00:00:00Z"),
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    payloadHash: createHash("sha256").update(body).digest("hex"),
    extraHeaders: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
  });
  assert.equal(signature, "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  assert.equal(headers.host, undefined, "fetch sets Host itself");
});

test("object URLs for both bucket URL styles", () => {
  assert.equal(objectUrl({ endpoint: "https://t3.storageapi.dev", bucket: "b-1", key: "fiber/x y.enc" }), "https://b-1.t3.storageapi.dev/fiber/x%20y.enc");
  assert.equal(objectUrl({ endpoint: "https://t3.storageapi.dev", bucket: "b-1", key: "k", style: "path" }), "https://t3.storageapi.dev/b-1/k");
});
