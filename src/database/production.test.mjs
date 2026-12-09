import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {productionContractFixture} from "./production.fixture.ts";
test("production approval ABI is shared, exact and contains no client-supplied owner or digest",async()=>{
 const golden=JSON.parse(await readFile(new URL("../../tests/fixtures/database-production-contract.json",import.meta.url),"utf8"));
 assert.deepEqual(productionContractFixture,golden);
 for(const key of ["ownerWindow","digest","key","password","secretRef"])assert.ok(!JSON.stringify(golden).includes(`"${key}":`));
 assert.equal(golden.approval.profileRevision,"9007199254740993");assert.equal(golden.scopes[1].seconds,900);
});
