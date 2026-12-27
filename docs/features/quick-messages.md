# Quick Messages

Save the messages you send often, then put one in the message box with a tap. Nothing is sent until you press **Send**, so you can edit the text first.

![Quick message buttons above the message box](/images/features/6930-quick-messages.png)

## Add your messages

1. Sign in, then open a channel or direct message.
2. Press **+** beside the message box and choose **Quick messages**.
3. Choose **Add quick message**, or **Manage quick messages** if you already have some.
4. Type the message, and a short button label if you want one. Without a label, the button shows the message.
5. Press **Save**.

Use the arrows to change the order. Your first four messages show as buttons above the message box; the rest are under **+** → **Quick messages**.

## Show the most used first

Open **+** → **Quick messages** and tick **Show the most used first**. The buttons then show the four messages you pick most in that channel. MeshMonitor counts each channel on its own, and all direct messages together. Messages you use equally often keep your own order. The order updates when you open a conversation, so a button never moves while you are about to press it.

## A separate list for a channel

By default every conversation uses one shared list. To give a channel its own:

1. Open the channel and press **+** → **Quick messages**.
2. Choose **Make a list for this channel**. It starts as a copy of the shared list.
3. Edit it and press **Save**.

From then on that channel shows only its own list. **Use the shared list** deletes it and goes back. Direct messages always use the shared list.

A list belongs to the channel's name, so it works on every source that has a channel of that name. If you rename the channel, it goes back to the shared list until you use the old name again.

## Good to know

- The text goes in at the cursor, so anything you already typed stays.
- The list belongs to your account. It follows you between browsers, works on every source, and no other user sees it.
- You can save up to 50 messages in each list, and lists for up to 50 channels. All channel lists together can take 64 KB, room for about four completely full ones. A label can have 32 characters.
- A message can be up to 200 bytes, which fits in one Meshtastic packet. Accented letters, Cyrillic and emoji use more than one byte each.
- MeshCore allows 160 bytes, and less in a channel, where your node name counts too. The editor marks a message that is too long for MeshCore.
- The Classic Reticulum direct message view does not have quick messages yet.

To set up canned messages on the radio itself, see [Canned Message Configuration](/features/device#canned-message-configuration).
