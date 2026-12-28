if exists("g:loaded_nerdree_live_preview_mapping")
  finish
endif
let g:loaded_nerdree_live_preview_mapping = 1

call NERDTreeAddKeyMap({
      \ 'key':           'gp',
      \ 'callback':      'NERDTreeLivePreview',
      \ 'quickhelpText': 'preview',
      \ })

function! NERDTreeLivePreview()
  " Get the path of the item under the cursor if possible:
  let current_file = g:NERDTreeFileNode.GetSelected()

  if current_file == {}
    return
  else
    call system("C:/APPL/Seer/Seer.exe " . current_file.path.str() . "")
    " call system("C:/APPL/QuickLook/QuickLook.exe " . current_file.path.str() . "")
    " exe 'pedit '.current_file.path.str()
  endif
endfunction
