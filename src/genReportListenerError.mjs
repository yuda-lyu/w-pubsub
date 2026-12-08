import evEmit from 'wsemi/src/evEmit.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'


//genReportListenerError, 用戶端事件(含服務端之procFun)之監聽器出錯通報函數, 作為wsemi evEmit之opt.funError(規則帳本R-EVENT-03):
//有error監聽者時以error事件交出原拋出值(同WPubsubClient之error事件契約), 否則經診斷出口, 只輸出固定詞彙之label與安全摘要{errType, errCode};
//派發error事件之該次不帶funError: error監聽器自身出錯改走evEmit之預設通報(診斷出口), 不遞迴
function genReportListenerError(ev, tag) {
    let diag = getDiag()
    return (err) => {
        if (ev.listenerCount('error') > 0) {
            evEmit(ev, 'error', [err], { tag })
            return
        }
        diag(`[wsemi ${tag}] listener threw`, diag.brief(err), undefined, 'error')
    }
}


export default genReportListenerError
