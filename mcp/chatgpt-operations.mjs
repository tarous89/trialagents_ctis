// Fixed operation names and narrow input contracts for the ChatGPT directory.
// The store and Claude adapter continue to use their existing dispatch contracts.
const operations = new Map()
function define(name, handler, selector, description, required, optional = [], destructive = false) {
  operations.set(name, {handler, selector, description, required, optional, destructive, files: optional.filter(key => fileParams.has(key))})
}
// Files the user attached in ChatGPT, declared in the tool's _meta as openai/fileParams: ChatGPT replaces the value
// with {download_url, file_id, mime_type, file_name}, and the server fetches the file (mcp/tools.mjs). The model
// cannot read an attachment's bytes, so without these the protocol was recorded by name only and could not be read.
export const fileParams = new Map([
  ['file', 'The file the user attached in this conversation (the protocol, IB, a template): pass the attachment itself, not its name. TrialAgents CTIS downloads and stores it, so every step can search and quote it.'],
  ['redacted_file', 'supply_document: the sponsor\'s redacted version (for example …_redacted.pdf) as an attachment of this conversation.'],
])

const projectFields = ['sponsor','phase','submission_type','eu_ct_number','countries']
function write(action, description, required, optional, destructive) {
  define('ctis_'+action, 'save_ctis', {action}, description, ['request_id', ...required], optional, destructive)
}
write('create_project','Create a new submission project.', ['code','name'], projectFields)
write('update_project','Change the supplied fields of an existing project. Their previous values are replaced.', ['project','revision'], ['code','name',...projectFields], true)
write('save_plan','Replace the complete active plan. Omitted documents and steps are removed from the active plan. Prior revisions are retained.', ['project','revision','documents','steps'], ['planning','not_applicable'], true)
const sourceContent = ['text','origin','coverage','part','parts','file','file_base64','file_name']
write('record_resource','Record a new study-level source or template with its text, its file, or both. Adds only: a source already recorded with the same name and version, or the same file, is returned unchanged (a file or text it lacks is added); use ctis_complete_resource to replace. A recorded source that clearly matches a supplied document of the plan is also recorded as that document\'s file (supplied_from_sources). Exclude identifiable patient data.', ['category','name','type'], ['project','version','doc_date','notes','link','attach_to_project',...sourceContent])
write('complete_resource','Add or replace the file or text (in parts) of a source already recorded: the original it lacks, a newer file, or your extract. A new file replaces the stored file and the text read from it; new text replaces the earlier text (or that part). Exclude identifiable patient data.', ['resource'], ['project','notes',...sourceContent], true)
// The most frequent save adds a new version (history kept) and is not destructive. Moving past open Input required
// findings on an earlier step is its own operation, so only that one needs the user's approval each time.
const versionFields = ['content','changes','claims','findings','addressed','fill','note','facts','checks','compared']
write('save_version','Save a new version of a deliverable and its findings; earlier versions are kept. Addressed findings can change review state.', ['project','deliverable','base'], versionFields)
write('reply','Post a reply to the selected comment or finding; earlier replies are kept. People mentioned are notified.', ['project','deliverable','thread','text'], [])
write('supply_document','Record the supplied file, or that it is held outside, as a new version of the document; earlier versions are kept. For a generate_if_missing document the sponsor\'s file replaces the drafted versions (History).', ['project','document'], ['resource','file','file_base64','file_name','held_outside','redacted_resource','redacted_file','redacted_file_base64','redacted_file_name','sponsor_version','note'])
write('set_reference_use','Remember that the user chose to go ahead with the current version of an unapproved reference document, for one adapted document or (without document) all of them, so the run does not ask again. use ask forgets the choice.', ['project'], ['document','use'])
write('save_redaction','Generate and save a redacted copy of an approved document for publication.', ['project','document','terms'], ['pdf_method','note'])
write('save_deviation','Save a deviation statement for an approved document against its national template.', ['project','document','deviations'], [])
function read(what, description, required = [], optional = []) {
  define('ctis_read_'+what, 'read_ctis', {what}, description, required, optional)
}
read('projects','List accessible submission projects.')
read('project','Read a project plan and its document statuses.', ['project'])
read('deliverable','Read a deliverable and its review threads.', ['project','deliverable'], ['n'])
read('logs','Read the activity log for one project.', ['project'])
read('planning','Read planning checklists and naming guidance.', [], ['countries','submission_type'])
read('catalog_item','Read a specified catalog item.', ['id'])
read('catalog_search','Search the CTIS template and checklist catalog.', [], ['query','category','country','language','code'])
read('sources','Find or read passages in stored project sources.', ['project'], ['resource','document','query','from','count','limit'])
write('start_run','Start, continue or resume the plan run: marks the next deliverable Running in the workspace. With resume true (only when the user asks to resume) it first clears a Failed run, of the deliverable\'s document or every failed run. Then call get_ctis_step.', ['project'], ['deliverable','resume'])
define('get_ctis_step','get_ctis_step',{},'Read, without changing anything, the context for running or revising one deliverable.', ['project'], ['deliverable','revise','full'])
define('ctis_redaction_context','get_ctis_step',{},'Read the approved document and instructions for making a redacted copy.', ['project','redaction'])
define('ctis_deviation_context','get_ctis_step',{},'Read the approved document and national template for a deviation statement.', ['project','deviation'])

export const chatgptOperations = operations
