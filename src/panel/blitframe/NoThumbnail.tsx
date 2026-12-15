import { Icon } from '../components/Icon';

export function NoThumbnail() {
  return (
    <span className="no-thumb" data-no-thumb>
      <Icon name="film" />
      No thumbnail
    </span>
  );
}
