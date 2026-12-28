use crate::{models::terminal::TerminalSize, ssh::ConnectionLease};
use russh::{ChannelMsg, ChannelWriteHalf, client};
use std::time::Duration;

// Only the PTY channel receives both window changes. Keep the character grid
// intact and require the helper to observe the transition on one open fd.
pub(super) async fn terminate(
    transport: &ConnectionLease,
    writer: &ChannelWriteHalf<client::Msg>,
    size: &TerminalSize,
) -> bool {
    let Ok(Ok((mut helper, _lease))) =
        tokio::time::timeout(Duration::from_millis(800), transport.open_session_channel()).await
    else {
        return false;
    };
    let [a, b, c, d] = rand::random::<[u16; 4]>().map(|v| v | 0x8000);
    let run = async {
        let resize = |x: u16, y: u16| {
            writer.window_change(size.cols.into(), size.rows.into(), x.into(), y.into())
        };
        resize(a, b).await.ok()?;
        let command = format!("python3 -I -S - {a} {b} {c} {d}");
        helper.exec(true, command.as_bytes()).await.ok()?;
        helper
            .data(&include_bytes!("foreground.py")[..])
            .await
            .ok()?;
        helper.eof().await.ok()?;
        let mut reply = Vec::new();
        let mut challenged = false;
        while let Some(msg) = helper.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    if reply.len() + data.len() > 6 {
                        return None;
                    }
                    reply.extend_from_slice(&data);
                    if !challenged && reply == b"ready\n" {
                        resize(c, d).await.ok()?;
                        challenged = true;
                    }
                }
                ChannelMsg::ExitStatus { exit_status: 0 } if challenged => return Some(()),
                ChannelMsg::Close | ChannelMsg::Failure | ChannelMsg::ExitSignal { .. } => break,
                _ => {}
            }
        }
        None
    };
    let result = tokio::time::timeout(Duration::from_secs(4), run).await;
    let _ = tokio::time::timeout(Duration::from_millis(200), helper.close()).await;
    matches!(result, Ok(Some(())))
}
