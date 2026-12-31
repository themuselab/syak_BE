/**
 * 파트너샵 신청 구글폼 → 어드민 '도입 문의' 자동 등록.
 * 디스코드 알림 스크립트와 같은 Apps Script 프로젝트에 둔다. FORM_ID는 그쪽 Code.gs에 있다.
 * installInquiryTrigger를 한 번 실행한다. Code.gs의 setupTrigger는 모든 트리거를 지우므로,
 * 그 함수를 다시 실행했다면 installInquiryTrigger도 다시 실행한다.
 * 폼과 같은 공개 접수 주소라 비밀키가 필요 없다.
 */
function sendInquiryToAdmin(e) {
  var answers = {};
  e.response.getItemResponses().forEach(function (item) {
    // 두 번째 질문에도 '인스타그램'이 들어 있어 '다른 연락'으로 구분한다
    var key = item.getItem().getTitle().indexOf('다른 연락') >= 0 ? 'contact' : 'instagram';
    answers[key] = String(item.getResponse() || '').trim();
  });
  var res = UrlFetchApp.fetch('https://api.themuselab.kr/api/v1/inquiries', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(answers), muteHttpExceptions: true,
  });
  // 실패하면 구글이 스크립트 소유자에게 메일로 알린다
  if (res.getResponseCode() !== 201) throw new Error('도입 문의 등록 실패: HTTP ' + res.getResponseCode());
}

function installInquiryTrigger() {
  var exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'sendInquiryToAdmin'; });
  if (!exists) ScriptApp.newTrigger('sendInquiryToAdmin').forForm(FORM_ID).onFormSubmit().create();
  Logger.log(ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }).join(', '));
}

/** 확인용: 가장 최근 응답을 어드민에 등록한다 */
function testInquiryLatest() {
  var all = FormApp.openById(FORM_ID).getResponses();
  Logger.log('응답 ' + all.length + '건');
  if (all.length) sendInquiryToAdmin({ response: all[all.length - 1] });
}
