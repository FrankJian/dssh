import type {DatabaseProductionApproval,DatabaseProductionStatus,ConfirmDatabaseApprovalRequest,DatabaseUnlockScope} from "../models/database.ts";
import {databaseContractFixture} from "./contracts.fixture.ts";
export const productionContractFixture={
  approval:{approvalId:"approval-synthetic",target:{sessionId:"session-synthetic-1",sessionGeneration:"9007199254740993"},profileId:"profile-synthetic-1",profileRevision:"9007199254740993",config:databaseContractFixture.profile.config,sql:"DELETE FROM synthetic_orders",statementCount:1,risks:["missingWhere","destructiveDdl","unknownStatement","multipleStatements","writeTransaction","executesAnalysis"],expiresInSeconds:60,unlockRequired:true,context:{database:"fixture",currentUser:"synthetic",currentSchema:"public",searchPath:"public"}} satisfies DatabaseProductionApproval,
  status:{production:true,locked:false,remainingSeconds:900,writeTransaction:true,auditIncomplete:true,context:{database:"fixture",currentUser:"synthetic",currentSchema:"public",searchPath:"public"}} satisfies DatabaseProductionStatus,
  confirmation:{target:{sessionId:"session-synthetic-1",sessionGeneration:"9007199254740993"},approvalId:"approval-synthetic",connectionName:"Synthetic",scope:{kind:"once"}} satisfies ConfirmDatabaseApprovalRequest,
  scopes:[{kind:"once"},{kind:"timed",seconds:900},{kind:"current"}] satisfies DatabaseUnlockScope[],
};
