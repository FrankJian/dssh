import type {DatabaseLibraryRequest,DatabaseLibraryPage,SavedDatabaseQuerySummary,DatabaseHistorySummary} from '../models/database';
export const databaseLibraryFixture={
 request:{profileId:'profile-synthetic',spaceId:null,search:'orders',cursor:null,limit:50} satisfies DatabaseLibraryRequest,
 saved:{items:[{id:'saved-synthetic',spaceId:'space-synthetic',profileId:'profile-synthetic',name:'Recent orders'}],nextCursor:null} satisfies DatabaseLibraryPage<SavedDatabaseQuerySummary>,
 history:{items:[{id:'9007199254740993',profileId:'profile-synthetic',createdAt:'2026-12-08T10:00:00Z',outcome:'done',elapsedMicros:'18446744073709551615',hasSql:false}],nextCursor:null} satisfies DatabaseLibraryPage<DatabaseHistorySummary>,
};
