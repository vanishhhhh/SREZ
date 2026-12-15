package postgresql

// Allow the external integration suite to use a short publication deadline.
var ProcessDueDropWithBudget = (*Management).processDueDrop
