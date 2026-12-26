import { crc32 } from 'node:zlib';

// Deterministic, uncompressed ZIP for these five fixed OOXML parts only. No
// external relationships, macros, user-provided XML or document automation.
function archive(parts:Record<string,string>):Buffer {
  const entries:Buffer[]=[],index:Buffer[]=[];
  let offset=0;
  const names=Object.keys(parts);
  for (const key of names) {
    const name=Buffer.from(key),bytes=Buffer.from(parts[key]);
    const header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x5c21,12); // ZIP DOS date 2026-01-01
    header.writeUInt32LE(crc32(bytes),14);
    header.writeUInt32LE(bytes.length,18);
    header.writeUInt32LE(bytes.length,22);
    header.writeUInt16LE(name.length,26);
    entries.push(header,name,bytes);
    const record=Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20,4);
    header.copy(record,6,4);
    record.writeUInt32LE(offset,42);
    index.push(record,name);
    offset+=header.length+name.length+bytes.length;
  }
  const directory=Buffer.concat(index);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length,8);
  end.writeUInt16LE(names.length,10);
  end.writeUInt32LE(directory.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...entries,directory,end]);
}

export function rmsWordDocument() {
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const prefix='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const namespace='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relation=(kind:string,file:string)=>prefix+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="'+rel+'/'+kind+'" Target="'+file+'"/></Relationships>';
  const paragraph=(content:string,size:number,color:string,editing=false)=>
    '<w:p><w:pPr><w:spacing w:after="220"/></w:pPr>'+
    (editing?'<w:permStart w:edGrp="everyone" w:id="1"/>':'')+
    '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/>'+
    '<w:color w:val="'+color+'"/><w:sz w:val="'+size+'"/></w:rPr><w:t>'+content+'</w:t></w:r>'+
    (editing?'<w:permEnd w:id="1"/>':'')+'</w:p>';
  const body=[
    paragraph('GXP   /   RMS     隔离测试件',23,'007568'),
    paragraph('记录副本填写验证',38,'162F37'),
    paragraph('在本次申请的独立副本中填写。保存后重开，核对更新后的标记与原件。',23,'526B70'),
    paragraph('开放区 · 允许更新',23,'007568'),
    paragraph('UAT-EDIT-0',30,'00675B',true),
    paragraph('受限区 · 保留原值',23,'526B70'),
    paragraph('UAT-LOCKED',30,'162F37')
  ].join('');
  return archive({
    '[Content_Types].xml':prefix+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'+
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
    '_rels/.rels':relation('officeDocument','word/document.xml'),
    'word/_rels/document.xml.rels':relation('settings','settings.xml'),
    'word/settings.xml':prefix+'<w:settings xmlns:w="'+namespace+'"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>',
    'word/document.xml':prefix+'<w:document xmlns:w="'+namespace+'"><w:body>'+body+
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>'
  });
}
